"""
Deploy Service - Handles deployment of adaptive agents.

Called by ASL but runs as a separate process/container with its own
deploy-target access. ASL has no knowledge of the deployment platform —
only this service does.

Architecture:
  ASL calls POST /deploy with agent_id, image_name, and config
  This service creates the workload, registers with LiteLLM
  Returns deployment result to ASL

The deployment platform (Kubernetes on Minikube or EKS) is selected by
the deploy_mode field on the request.  All platform-specific logic lives
in backends/local.py and backends/eks.py — this file is platform-agnostic.
"""

import asyncio
import logging
import os
import subprocess
import time
from typing import Any
from urllib.parse import urlsplit, urlunsplit

import httpx
from fastapi import FastAPI, HTTPException
from pydantic import BaseModel, Field

import manifests
from backends import get_backend

logging.basicConfig(
    level=logging.INFO,
    format="[%(asctime)s] %(levelname)s - %(message)s",
)
logger = logging.getLogger(__name__)

app = FastAPI(title="Adaptive Agent Deploy Service", version="0.1.0")

AGENT_DEFAULT_PORT = 8000

# ── Deploy defaults (env-var controlled) ─────────────────────────────────────
DEFAULT_DEPLOY_MODE = os.getenv("DEPLOY_DEFAULT_MODE", "local")
DEFAULT_NAMESPACE = os.getenv("DEPLOY_DEFAULT_NAMESPACE", "adaptive-agents")
DEPLOY_K8S_CLUSTER_DOMAIN = os.getenv("DEPLOY_K8S_CLUSTER_DOMAIN", "cluster.local")
LOCAL_K8S_BRIDGE_HOST = os.getenv("LOCAL_K8S_BRIDGE_HOST", "host.minikube.internal")


# ── HTTP Models ───────────────────────────────────────────────────────────────


class DeployRequest(BaseModel):
    agent_id: str = Field(description="Agent ID (used for resource names)")
    image_name: str = Field(description="Full Docker image reference with tag (from /build)")
    namespace: str = Field(default=DEFAULT_NAMESPACE)
    deploy_mode: str = Field(
        default=DEFAULT_DEPLOY_MODE,
        description="'local' (Minikube + port-forward) or 'eks' (ALB Ingress)",
    )
    runtime_secrets: dict[str, str] | None = Field(default=None)
    env_config: dict[str, str] | None = Field(default=None)
    register_to_litellm: bool = Field(default=True)
    litellm_url: str | None = Field(default=None)
    litellm_api_key: str | None = Field(default=None)
    litellm_model_name: str | None = Field(default=None)
    agent_public_url: str | None = Field(default=None)
    health_timeout: int = Field(default=120)


class DeployResponse(BaseModel):
    image_name: str
    deployment_name: str
    service_name: str
    namespace: str
    agent_url: str
    registration: dict[str, Any]
    registered_agent_url: str = ""


# ── LiteLLM registration ──────────────────────────────────────────────────────


def _rewrite_localhost_url_for_local_mode(url: str) -> str:
    """Rewrite localhost/127.0.0.1 URLs to a Minikube-reachable host."""
    parsed = urlsplit(url)
    if parsed.hostname not in {"localhost", "127.0.0.1"}:
        return url

    netloc = LOCAL_K8S_BRIDGE_HOST
    if parsed.port is not None:
        netloc = f"{LOCAL_K8S_BRIDGE_HOST}:{parsed.port}"

    return urlunsplit((parsed.scheme, netloc, parsed.path, parsed.query, parsed.fragment))


async def _poll_litellm_agent_url(
    client: httpx.AsyncClient,
    litellm_url: str,
    agent_name: str,
    headers: dict[str, str],
    timeout: int = 30,
    interval: float = 2.0,
) -> str:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        resp = await client.get(f"{litellm_url}/v1/agents", headers=headers)
        resp.raise_for_status()
        for agent in resp.json():
            if agent.get("agent_name") == agent_name:
                url = (agent.get("agent_card_params") or {}).get("url", "")
                if url:
                    return url
        await asyncio.sleep(interval)
    raise RuntimeError(
        f"Agent '{agent_name}' did not appear in LiteLLM /v1/agents with a "
        f"non-empty url within {timeout}s"
    )


async def _register_with_litellm(
    *,
    probe_url: str,
    registered_agent_url: str,
    litellm_url: str,
    litellm_api_key: str = "",
    litellm_model_name: str | None = None,
    health_timeout: int = 120,
    health_interval: float = 2.0,
) -> dict[str, Any]:
    litellm_url = litellm_url.rstrip("/")
    probe_url = probe_url.rstrip("/")

    async with httpx.AsyncClient(timeout=15) as client:
        deadline = time.monotonic() + health_timeout
        while time.monotonic() < deadline:
            try:
                health = await client.get(f"{probe_url}/health")
                if health.status_code == 200 and health.json().get("status") == "ok":
                    break
            except Exception:
                pass
            await asyncio.sleep(health_interval)
        else:
            raise RuntimeError(
                f"Agent at {probe_url} did not become healthy within {health_timeout}s"
            )

        card_resp = await client.get(f"{probe_url}/.well-known/agent-card.json")
        card_resp.raise_for_status()
        card = card_resp.json()
        agent_name = card.get("name", "")
        model_name = litellm_model_name or f"a2a/{agent_name}"
        headers = {"Authorization": f"Bearer {litellm_api_key}"} if litellm_api_key else {}

        def _payload() -> dict[str, Any]:
            return {
                "agent_name": agent_name,
                "agent_description": card.get("description", ""),
                "litellm_params": {"model": model_name},
                "agent_card_params": {
                    **card,
                    "url": registered_agent_url.rstrip("/") + "/",
                },
            }

        reg = await client.post(f"{litellm_url}/v1/agents", json=_payload(), headers=headers)

        if reg.status_code not in (200, 201):
            if (
                "unique" in reg.text.lower()
                or "already exists" in reg.text.lower()
                or reg.status_code == 422
            ):
                existing = await client.get(f"{litellm_url}/v1/agents", headers=headers)
                existing.raise_for_status()
                existing_id = next(
                    (a["agent_id"] for a in existing.json() if a.get("agent_name") == agent_name),
                    None,
                )
                if existing_id:
                    await client.delete(
                        f"{litellm_url}/v1/agents/{existing_id}", headers=headers
                    )
                reg = await client.post(
                    f"{litellm_url}/v1/agents", json=_payload(), headers=headers
                )
            reg.raise_for_status()

        confirmed_url = await _poll_litellm_agent_url(
            client=client,
            litellm_url=litellm_url,
            agent_name=agent_name,
            headers=headers,
        )
        logger.info(
            "✅ Registered '%s' with LiteLLM (model=%s, url=%s)",
            agent_name, model_name, confirmed_url,
        )
        return {**reg.json(), "registered_agent_url": confirmed_url}


# ── Core deploy logic ─────────────────────────────────────────────────────────


async def _deploy(request: DeployRequest) -> dict[str, Any]:
    backend = get_backend(request.deploy_mode)

    if not backend.verify():
        raise RuntimeError(
            f"Deploy target is unreachable for mode '{request.deploy_mode}' — "
            "check your backend scripts/credentials"
        )

    await backend.verify_image(request.image_name)

    backend.apply_manifest(manifests.generate_namespace_yaml(request.namespace))
    logger.info("✅ Namespace '%s' ensured", request.namespace)

    # Resource names must start with a letter (DNS-1035 compliance).
    workload_name = request.agent_id.replace("_", "-")
    if workload_name[0].isdigit():
        workload_name = f"agent-{workload_name}"

    deployment_name = f"{workload_name}-deployment"
    service_name = f"{workload_name}-service"
    configmap_name = f"{workload_name}-config"
    secret_name = f"{workload_name}-secret"

    logger.info("[DEPLOY] Agent '%s' → namespace '%s'", request.agent_id, request.namespace)

    env_data = request.env_config or {}
    if env_data:
        backend.apply_manifest(
            manifests.generate_configmap_yaml(configmap_name, request.namespace, env_data)
        )
        logger.info("✅ Applied ConfigMap '%s'", configmap_name)

    secret_data = backend.rewrite_secrets(dict(request.runtime_secrets or {}))
    if secret_data:
        backend.apply_manifest(
            manifests.generate_secret_yaml(secret_name, request.namespace, secret_data)
        )
        logger.info("✅ Applied Secret '%s'", secret_name)

    workload_image = backend.rewrite_image(request.image_name)

    backend.apply_manifest(
        manifests.generate_deployment_yaml(
            name=deployment_name,
            namespace=request.namespace,
            image=workload_image,
            port=AGENT_DEFAULT_PORT,
            agent_id=workload_name,
            configmap_name=configmap_name if env_data else None,
            secret_name=secret_name if secret_data else None,
        )
    )
    backend.apply_manifest(
        manifests.generate_service_yaml(
            name=service_name,
            namespace=request.namespace,
            port=AGENT_DEFAULT_PORT,
            agent_id=workload_name,
        )
    )

    logger.info("[DEPLOY] Waiting for workload to be ready...")
    if not await backend.wait_for_ready(
        deployment_name, request.namespace, timeout=request.health_timeout
    ):
        raise RuntimeError(f"Workload '{deployment_name}' did not become ready")

    agent_url = (
        f"http://{service_name}.{request.namespace}.svc.{DEPLOY_K8S_CLUSTER_DOMAIN}:{AGENT_DEFAULT_PORT}"
    )
    logger.info("[DEPLOY] ✅ Agent '%s' deployed — service: %s", request.agent_id, service_name)

    registration: dict[str, Any] = {
        "status": "skipped",
        "message": "LiteLLM registration not requested.",
    }
    registered_agent_url = ""

    if request.register_to_litellm:
        litellm_url = (request.litellm_url or os.getenv("LITELLM_BASE_URL", "")).rstrip("/")
        if request.deploy_mode == "local" and litellm_url:
            rewritten_litellm_url = _rewrite_localhost_url_for_local_mode(litellm_url)
            if rewritten_litellm_url != litellm_url:
                logger.info(
                    "[DEPLOY] Rewrote LiteLLM URL for Minikube: %s → %s",
                    litellm_url,
                    rewritten_litellm_url,
                )
            litellm_url = rewritten_litellm_url
        if not litellm_url:
            registration = {"status": "skipped", "message": "No LiteLLM URL configured."}
        else:
            litellm_api_key = request.litellm_api_key or os.getenv("LITELLM_API_KEY", "")
            try:
                access = await backend.resolve_agent_access(
                    agent_id=request.agent_id,
                    workload_name=workload_name,
                    service_name=service_name,
                    namespace=request.namespace,
                    agent_port=AGENT_DEFAULT_PORT,
                    agent_public_url=request.agent_public_url,
                )
                response = await _register_with_litellm(
                    probe_url=access.probe_url,
                    registered_agent_url=access.url_for_litellm,
                    litellm_url=litellm_url,
                    litellm_api_key=litellm_api_key,
                    litellm_model_name=request.litellm_model_name,
                    health_timeout=request.health_timeout,
                )
                registered_agent_url = response.get("registered_agent_url", "")
                registration = {
                    "status": "registered",
                    "litellm_url": litellm_url,
                    "registered_agent_url": registered_agent_url,
                    "response": response,
                    **access.extra,
                }
            except Exception as exc:
                logger.error(
                    "[DEPLOY] LiteLLM registration failed for '%s': %s",
                    request.agent_id, exc,
                )
                backend.cleanup_on_error(request.agent_id)
                raise RuntimeError(f"LiteLLM registration failed: {exc}") from exc

    return {
        "image_name": request.image_name,
        "deployment_name": deployment_name,
        "service_name": service_name,
        "namespace": request.namespace,
        "agent_url": agent_url,
        "registration": registration,
        "registered_agent_url": registered_agent_url,
    }


# ── HTTP endpoints ────────────────────────────────────────────────────────────


@app.get("/health")
async def health_check():
    return {"status": "healthy", "service": "deploy-service"}


@app.post("/deploy", response_model=DeployResponse)
async def deploy_agent(request: DeployRequest):
    """
    Deploy an adaptive agent image to the configured deployment platform.

    Caller (ASL) supplies the image_name produced by the Build Service and any
    runtime config. This service owns all platform operations — ASL has no
    direct access to the deployment target.
    """
    logger.info(
        "[DEPLOY] Received deploy request: agent_id=%s image=%s mode=%s",
        request.agent_id, request.image_name, request.deploy_mode,
    )
    try:
        result = await _deploy(request)
        return DeployResponse(**result)
    except ValueError as e:
        logger.error("[DEPLOY] ❌ Invalid deploy mode: %s", e)
        raise HTTPException(status_code=400, detail=str(e))
    except subprocess.TimeoutExpired as e:
        logger.error("[DEPLOY] ❌ Command timed out: %s", e)
        raise HTTPException(status_code=504, detail=f"Deploy command timed out: {e}")
    except RuntimeError as e:
        logger.error("[DEPLOY] ❌ Deploy failed: %s", e)
        raise HTTPException(status_code=500, detail=str(e))
    except Exception as e:
        logger.exception("[DEPLOY] ❌ Unexpected error")
        raise HTTPException(status_code=500, detail=f"Unexpected error: {e}")


if __name__ == "__main__":
    import uvicorn
    uvicorn.run(app, host="0.0.0.0", port=8000)
