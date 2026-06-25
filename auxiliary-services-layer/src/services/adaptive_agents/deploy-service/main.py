"""
Deploy Service - Handles deployment of adaptive agents.

Called by ASL but runs as a separate process/container with its own
deploy-target access. ASL has no knowledge of the deployment platform —
only this service does.

Architecture:
  ASL calls POST /deploy with agent_id, image_name, and config
  This service creates the workload, registers with LiteLLM
  Returns deployment result to ASL

The deployment platform (Kubernetes, ECS, Nomad, …) is selected entirely
via environment variables — no code changes needed to swap backends.
"""

import asyncio
import atexit
import base64
import logging
import os
import shlex
import socket
import subprocess
import tempfile
import time
from pathlib import Path
from typing import Any

import httpx
from fastapi import FastAPI, HTTPException
from jinja2 import Environment, FileSystemLoader
from pydantic import BaseModel, Field

logging.basicConfig(
    level=logging.INFO,
    format="[%(asctime)s] %(levelname)s - %(message)s",
)
logger = logging.getLogger(__name__)

app = FastAPI(title="Adaptive Agent Deploy Service", version="0.1.0")

# ── Constants ─────────────────────────────────────────────────────────────────

AGENT_DEFAULT_PORT = 8000

# Persistent port-forwards: agent_id → (local_port, Popen).
# Only used in local/Minikube mode where LiteLLM runs on the host.
_AGENT_PORT_FORWARDS: dict[str, tuple[int, subprocess.Popen]] = {}


# ── Deploy command configuration ──────────────────────────────────────────────
# Controlled entirely via environment variables — no code changes needed.
#
# DEPLOY_APPLY_MANIFEST_CMD_TEMPLATE
#   Command to apply a workload manifest.
#   Use "-" at the end for stdin: "kubectl apply -f -"
#   Or use {manifest_file} placeholder for file-based tools:
#     "aws ecs register-task-definition --cli-input-json {manifest_file}"
#
# DEPLOY_WAIT_READY_CMD_TEMPLATE
#   Command to poll for workload readiness.  Called in a retry loop.
#   Placeholders: {name}  {namespace}  {timeout}
#   e.g. "kubectl wait --for=condition=ready pod --selector=app={name} --namespace={namespace} --timeout={timeout}s"
#
# DEPLOY_GET_URL_CMD_TEMPLATE
#   Command to retrieve the public URL of the deployed workload.
#   Placeholders: {name}  {namespace}
#   e.g. "kubectl get ingress {name}-ingress -n {namespace} -o jsonpath={.status.loadBalancer.ingress[0].hostname}"
#
# DEPLOY_VERIFY_CMD_TEMPLATE  (optional, default "" = skip)
#   Command to verify connectivity to the deploy target before proceeding.
#   e.g. "kubectl cluster-info"
#
# DEPLOY_PORT_FORWARD_CMD_TEMPLATE  (optional, default "" = skip; only used in local mode)
#   Command to open a port-forward to a running workload.
#   Placeholders: {service_name}  {local_port}  {remote_port}  {namespace}
#   e.g. "kubectl port-forward service/{service_name} {local_port}:{remote_port} --namespace={namespace}"
#
# DEPLOY_TEMPLATE_DIR  (optional, default = bundled k8s_templates/)
#   Path to the Jinja2 manifest template directory.
#
# Defaults (set in .env for local dev, overridden in K8s ConfigMap for production):
#   DEPLOY_APPLY_MANIFEST_CMD_TEMPLATE=kubectl apply -f -
#   DEPLOY_WAIT_READY_CMD_TEMPLATE=kubectl wait --for=condition=ready pod --selector=app={name} --namespace={namespace} --timeout={timeout}s
#   DEPLOY_GET_URL_CMD_TEMPLATE=kubectl get ingress {name}-ingress -n {namespace} -o jsonpath={.status.loadBalancer.ingress[0].hostname}
#   DEPLOY_VERIFY_CMD_TEMPLATE=kubectl cluster-info
#   DEPLOY_PORT_FORWARD_CMD_TEMPLATE=kubectl port-forward service/{service_name} {local_port}:{remote_port} --namespace={namespace}
#   DEPLOY_TEMPLATE_DIR=<bundled k8s_templates>
DEPLOY_APPLY_MANIFEST_CMD_TEMPLATE = os.environ["DEPLOY_APPLY_MANIFEST_CMD_TEMPLATE"]
DEPLOY_WAIT_READY_CMD_TEMPLATE = os.environ["DEPLOY_WAIT_READY_CMD_TEMPLATE"]
DEPLOY_GET_URL_CMD_TEMPLATE = os.environ["DEPLOY_GET_URL_CMD_TEMPLATE"]
DEPLOY_VERIFY_CMD_TEMPLATE = os.environ.get("DEPLOY_VERIFY_CMD_TEMPLATE", "")
DEPLOY_PORT_FORWARD_CMD_TEMPLATE = os.environ.get("DEPLOY_PORT_FORWARD_CMD_TEMPLATE", "")

DEPLOY_TEMPLATE_DIR = Path(
    os.environ.get("DEPLOY_TEMPLATE_DIR", str(Path(__file__).resolve().parent / "k8s_templates"))
)

# Workload resource sizing — env var names kept for backwards compatibility.
WORKLOAD_CPU_REQUEST = os.getenv("K8S_CPU_REQUEST", "100m")
WORKLOAD_MEMORY_REQUEST = os.getenv("K8S_MEMORY_REQUEST", "256Mi")
WORKLOAD_CPU_LIMIT = os.getenv("K8S_CPU_LIMIT", "500m")
WORKLOAD_MEMORY_LIMIT = os.getenv("K8S_MEMORY_LIMIT", "512Mi")

_JINJA_ENV: Environment | None = None


# ── HTTP Models ───────────────────────────────────────────────────────────────


class DeployRequest(BaseModel):
    agent_id: str = Field(description="Agent ID (used for resource names)")
    image_name: str = Field(description="Full Docker image reference with tag (from /build)")
    namespace: str = Field(default="adaptive-agents")
    deploy_mode: str = Field(
        default="local",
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


# ── Jinja2 template env ───────────────────────────────────────────────────────


def _get_jinja_env() -> Environment:
    global _JINJA_ENV
    if _JINJA_ENV is None:
        _JINJA_ENV = Environment(
            loader=FileSystemLoader(str(DEPLOY_TEMPLATE_DIR)),
            trim_blocks=True,
            lstrip_blocks=True,
            keep_trailing_newline=True,
        )
    return _JINJA_ENV


# ── Manifest generation (Jinja2) ──────────────────────────────────────────────


def _generate_deployment_yaml(
    name: str,
    namespace: str,
    image: str,
    port: int,
    agent_id: str,
    configmap_name: str | None = None,
    secret_name: str | None = None,
    cpu_request: str = WORKLOAD_CPU_REQUEST,
    memory_request: str = WORKLOAD_MEMORY_REQUEST,
    cpu_limit: str = WORKLOAD_CPU_LIMIT,
    memory_limit: str = WORKLOAD_MEMORY_LIMIT,
) -> str:
    return _get_jinja_env().get_template("deployment.yaml.j2").render(
        name=name,
        namespace=namespace,
        image=image,
        port=port,
        agent_id=agent_id,
        configmap_name=configmap_name,
        secret_name=secret_name,
        cpu_request=cpu_request,
        memory_request=memory_request,
        cpu_limit=cpu_limit,
        memory_limit=memory_limit,
    )


def _generate_service_yaml(name: str, namespace: str, port: int, agent_id: str) -> str:
    return _get_jinja_env().get_template("service.yaml.j2").render(
        name=name,
        namespace=namespace,
        port=port,
        agent_id=agent_id,
        deployment_name=f"{agent_id}-deployment",
    )


def _generate_ingress_yaml(
    name: str,
    namespace: str,
    service_name: str,
    agent_port: int,
    ingress_class: str = "alb",
) -> str:
    return _get_jinja_env().get_template("ingress.yaml.j2").render(
        name=name,
        namespace=namespace,
        service_name=service_name,
        agent_port=agent_port,
        ingress_class=ingress_class,
    )


def _generate_namespace_yaml(namespace: str) -> str:
    return _get_jinja_env().get_template("namespace.yaml.j2").render(namespace=namespace)


def _generate_configmap_yaml(name: str, namespace: str, data: dict[str, str]) -> str:
    return _get_jinja_env().get_template("configmap.yaml.j2").render(
        name=name,
        namespace=namespace,
        items=data,
    )


def _generate_secret_yaml(name: str, namespace: str, data: dict[str, str]) -> str:
    encoded = {k: base64.b64encode(v.encode()).decode() for k, v in data.items()}
    return _get_jinja_env().get_template("secret.yaml.j2").render(
        name=name,
        namespace=namespace,
        items=encoded,
    )


# ── Command runner functions ──────────────────────────────────────────────────
# These mirror the pattern from the build-service: format the env var template
# with placeholders then execute via subprocess.  No tool names are hardcoded.


def _run_apply_manifest(yaml_content: str) -> None:
    """Apply a manifest.  Supports stdin ("-f -") and file-based ("{manifest_file}") modes."""
    cmd_template = DEPLOY_APPLY_MANIFEST_CMD_TEMPLATE
    try:
        if "{manifest_file}" in cmd_template:
            with tempfile.NamedTemporaryFile(mode="w", suffix=".yaml", delete=False) as f:
                f.write(yaml_content)
                manifest_file = f.name
            try:
                cmd = cmd_template.format(manifest_file=manifest_file)
                subprocess.run(shlex.split(cmd), capture_output=True, text=True, check=True, timeout=30)
            finally:
                os.unlink(manifest_file)
        else:
            subprocess.run(
                shlex.split(cmd_template),
                input=yaml_content,
                capture_output=True,
                text=True,
                check=True,
                timeout=30,
            )
    except subprocess.CalledProcessError as e:
        raise RuntimeError(f"Manifest apply failed: {e.stderr}") from e


def _run_verify() -> bool:
    """Verify connectivity to the deploy target.  Returns True if ok or check is skipped."""
    if not DEPLOY_VERIFY_CMD_TEMPLATE.strip():
        logger.info("[DEPLOY] DEPLOY_VERIFY_CMD_TEMPLATE is empty — skipping connectivity check")
        return True
    try:
        subprocess.run(
            shlex.split(DEPLOY_VERIFY_CMD_TEMPLATE),
            capture_output=True, text=True, check=True, timeout=10,
        )
        return True
    except Exception:
        return False


def _run_ensure_namespace(namespace: str) -> None:
    """Ensure the target namespace/group exists (idempotent apply)."""
    _run_apply_manifest(_generate_namespace_yaml(namespace))
    logger.info("✅ Namespace '%s' ensured", namespace)


async def _wait_for_ready(name: str, namespace: str, timeout: int = 120) -> bool:
    """Poll for workload readiness using the configured wait command."""
    if not DEPLOY_WAIT_READY_CMD_TEMPLATE.strip():
        logger.info("[DEPLOY] DEPLOY_WAIT_READY_CMD_TEMPLATE is empty — skipping readiness check")
        return True
    start = time.time()
    while time.time() - start < timeout:
        try:
            cmd = DEPLOY_WAIT_READY_CMD_TEMPLATE.format(name=name, namespace=namespace, timeout=10)
            result = subprocess.run(
                shlex.split(cmd),
                capture_output=True,
                text=True,
                timeout=15,
            )
            if result.returncode == 0:
                logger.info("✅ Workload '%s' is ready", name)
                return True
        except subprocess.TimeoutExpired:
            pass
        await asyncio.sleep(2)
    logger.error("❌ Timeout waiting for workload '%s' to be ready", name)
    return False


def _run_get_url(name: str, namespace: str) -> str:
    """Retrieve the public URL of the deployed workload."""
    cmd = DEPLOY_GET_URL_CMD_TEMPLATE.format(name=name, namespace=namespace)
    try:
        result = subprocess.run(
            shlex.split(cmd),
            capture_output=True, text=True, check=True, timeout=15,
        )
        hostname = result.stdout.strip()
        if not hostname:
            raise RuntimeError(
                f"URL command returned empty output for '{name}' — "
                "the load balancer / ingress may still be provisioning"
            )
        return hostname
    except subprocess.CalledProcessError as e:
        raise RuntimeError(f"Failed to get workload URL: {e.stderr}") from e


def _run_port_forward(
    service_name: str, local_port: int, remote_port: int, namespace: str
) -> subprocess.Popen | None:
    """Start a persistent port-forward process (local mode only)."""
    if not DEPLOY_PORT_FORWARD_CMD_TEMPLATE.strip():
        logger.warning("[DEPLOY] DEPLOY_PORT_FORWARD_CMD_TEMPLATE is empty — port-forward not started")
        return None
    cmd = DEPLOY_PORT_FORWARD_CMD_TEMPLATE.format(
        service_name=service_name,
        local_port=local_port,
        remote_port=remote_port,
        namespace=namespace,
    )
    logger.info("[DEPLOY] Port-forward command: %s", cmd)
    try:
        proc = subprocess.Popen(
            shlex.split(cmd),
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
        )
        time.sleep(2)
        if proc.poll() is not None:
            _, stderr = proc.communicate()
            logger.error("Port-forward failed immediately: %s", stderr)
            return None
        logger.info("✅ Port-forward: %d -> %s:%d (ns=%s)", local_port, service_name, remote_port, namespace)
        return proc
    except Exception as e:
        logger.error("Failed to start port-forward: %s", e)
        return None


# ── Port-forward management (local mode only) ─────────────────────────────────


def _find_free_local_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def _stop_port_forward_proc(proc: subprocess.Popen) -> None:
    if proc and proc.poll() is None:
        proc.terminate()
        try:
            proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            proc.kill()


def stop_agent_port_forward(agent_id: str) -> None:
    entry = _AGENT_PORT_FORWARDS.pop(agent_id, None)
    if entry is not None:
        _, proc = entry
        _stop_port_forward_proc(proc)
        logger.info("Stopped port-forward for agent '%s'", agent_id)


def ensure_agent_port_forward(
    agent_id: str, service_name: str, namespace: str, agent_port: int
) -> int:
    stop_agent_port_forward(agent_id)
    local_port = _find_free_local_port()
    proc = _run_port_forward(service_name, local_port, agent_port, namespace)
    if not proc:
        raise RuntimeError(f"Failed to start port-forward to service '{service_name}'")
    _AGENT_PORT_FORWARDS[agent_id] = (local_port, proc)
    return local_port


@atexit.register
def _cleanup_all_port_forwards() -> None:
    for agent_id in list(_AGENT_PORT_FORWARDS.keys()):
        stop_agent_port_forward(agent_id)


# ── Image verification ────────────────────────────────────────────────────────


async def _verify_local_registry_image(image_name: str) -> None:
    check_name = image_name.replace("host.minikube.internal", "localhost")
    slash_idx = check_name.find("/")
    if slash_idx == -1:
        logger.warning("Cannot verify image '%s': no registry host found", image_name)
        return
    registry = check_name[:slash_idx]
    rest = check_name[slash_idx + 1:]
    repo, tag = rest.rsplit(":", 1) if ":" in rest.split("/")[-1] else (rest, "latest")
    url = f"http://{registry}/v2/{repo}/manifests/{tag}"
    try:
        async with httpx.AsyncClient() as client:
            resp = await client.head(
                url,
                headers={"Accept": "application/vnd.docker.distribution.manifest.v2+json, application/vnd.oci.image.manifest.v1+json"},
                timeout=10.0,
            )
        if resp.status_code == 200:
            logger.info("✅ Image verified in local registry: %s", image_name)
        elif resp.status_code == 404:
            raise RuntimeError(
                f"Image not found in local registry: {image_name}\n"
                f"  Checked: HEAD {url} → 404\n"
                "  Ensure the /build step completed successfully."
            )
        else:
            logger.warning("Registry returned HTTP %s for %s — proceeding", resp.status_code, url)
    except httpx.RequestError as exc:
        logger.warning("Could not reach registry to verify '%s': %s — proceeding", image_name, exc)


async def _verify_ecr_image(image_name: str) -> None:
    slash_idx = image_name.find("/")
    if slash_idx == -1:
        logger.warning("Cannot verify ECR image '%s': unexpected format", image_name)
        return
    rest = image_name[slash_idx + 1:]
    repo, tag = rest.rsplit(":", 1) if ":" in rest else (rest, "latest")
    try:
        result = subprocess.run(
            [
                "aws", "ecr", "describe-images",
                "--repository-name", repo,
                "--image-ids", f"imageTag={tag}",
                "--query", "imageDetails[0].imageTags",
                "--output", "json",
            ],
            capture_output=True,
            text=True,
            timeout=30,
        )
        if result.returncode == 0:
            logger.info("✅ Image verified in ECR: %s", image_name)
        elif "ImageNotFoundException" in result.stderr or "does not exist" in result.stderr:
            raise RuntimeError(
                f"Image not found in ECR: {image_name}\n"
                f"  {result.stderr.strip()}"
            )
        else:
            logger.warning("ECR check returned %s: %s — proceeding", result.returncode, result.stderr.strip())
    except FileNotFoundError:
        logger.warning("aws CLI not found — skipping ECR image verification")
    except subprocess.TimeoutExpired:
        logger.warning("ECR image verification timed out — proceeding")


async def _verify_image_in_registry(image_name: str) -> None:
    logger.info("Verifying image exists in registry: %s", image_name)
    if "amazonaws.com" in image_name:
        await _verify_ecr_image(image_name)
    else:
        await _verify_local_registry_image(image_name)


# ── LiteLLM registration ──────────────────────────────────────────────────────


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
        # Wait for agent health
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

        # Fetch AgentCard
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

        # Upsert: delete existing and re-create on conflict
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
                    await client.delete(f"{litellm_url}/v1/agents/{existing_id}", headers=headers)
                reg = await client.post(f"{litellm_url}/v1/agents", json=_payload(), headers=headers)
            reg.raise_for_status()

        confirmed_url = await _poll_litellm_agent_url(
            client=client,
            litellm_url=litellm_url,
            agent_name=agent_name,
            headers=headers,
        )
        logger.info("✅ Registered '%s' with LiteLLM (model=%s, url=%s)", agent_name, model_name, confirmed_url)
        return {**reg.json(), "registered_agent_url": confirmed_url}


# ── Core deploy logic ─────────────────────────────────────────────────────────


async def _deploy(request: DeployRequest) -> dict[str, Any]:
    if not _run_verify():
        raise RuntimeError("Deploy target is unreachable — check DEPLOY_VERIFY_CMD_TEMPLATE")

    await _verify_image_in_registry(request.image_name)

    _run_ensure_namespace(request.namespace)

    # Resource names must start with a letter (DNS-1035 compliance for K8s;
    # also good hygiene for other platforms).
    workload_name = request.agent_id.replace("_", "-")
    if workload_name[0].isdigit():
        workload_name = f"agent-{workload_name}"

    deployment_name = f"{workload_name}-deployment"
    service_name = f"{workload_name}-service"
    configmap_name = f"{workload_name}-config"
    secret_name = f"{workload_name}-secret"

    logger.info("[DEPLOY] Agent '%s' → namespace '%s'", request.agent_id, request.namespace)

    # ConfigMap
    env_data = request.env_config or {}
    if env_data:
        _run_apply_manifest(_generate_configmap_yaml(configmap_name, request.namespace, env_data))
        logger.info("✅ Applied ConfigMap '%s'", configmap_name)

    # Secret
    secret_data = dict(request.runtime_secrets or {})
    if request.deploy_mode == "local" and "LLM_API_BASE" in secret_data:
        original = secret_data["LLM_API_BASE"]
        if "localhost" in original:
            secret_data["LLM_API_BASE"] = original.replace("localhost", "host.minikube.internal", 1)
            logger.info(
                "[DEPLOY] Rewrote LLM_API_BASE for Minikube: %s → %s",
                original,
                secret_data["LLM_API_BASE"],
            )
    if secret_data:
        _run_apply_manifest(_generate_secret_yaml(secret_name, request.namespace, secret_data))
        logger.info("✅ Applied Secret '%s'", secret_name)

    # Rewrite image hostname for Minikube: localhost → host.minikube.internal
    workload_image = request.image_name
    if request.deploy_mode == "local" and request.image_name.startswith("localhost:"):
        workload_image = request.image_name.replace("localhost:", "host.minikube.internal:", 1)
        logger.info("[DEPLOY] Rewrote image ref for Minikube: %s → %s", request.image_name, workload_image)

    # Deployment
    _run_apply_manifest(_generate_deployment_yaml(
        name=deployment_name,
        namespace=request.namespace,
        image=workload_image,
        port=AGENT_DEFAULT_PORT,
        agent_id=workload_name,
        configmap_name=configmap_name if env_data else None,
        secret_name=secret_name if secret_data else None,
    ))

    # Service
    _run_apply_manifest(_generate_service_yaml(
        name=service_name,
        namespace=request.namespace,
        port=AGENT_DEFAULT_PORT,
        agent_id=workload_name,
    ))

    logger.info("[DEPLOY] Waiting for workload to be ready...")
    if not await _wait_for_ready(deployment_name, request.namespace, timeout=request.health_timeout):
        raise RuntimeError(f"Workload '{deployment_name}' did not become ready")

    agent_url = f"http://{service_name}.{request.namespace}.svc.cluster.local:{AGENT_DEFAULT_PORT}"
    logger.info("[DEPLOY] ✅ Agent '%s' deployed — service: %s", request.agent_id, service_name)

    # LiteLLM registration
    registration: dict[str, Any] = {"status": "skipped", "message": "LiteLLM registration not requested."}
    registered_agent_url = ""

    if request.register_to_litellm:
        litellm_url = (request.litellm_url or os.getenv("LITELLM_BASE_URL", "")).rstrip("/")
        if not litellm_url:
            registration = {"status": "skipped", "message": "No LiteLLM URL configured."}
        else:
            litellm_api_key = request.litellm_api_key or os.getenv("LITELLM_API_KEY", "")
            try:
                if request.deploy_mode == "eks":
                    # EKS: create ALB Ingress, get public hostname
                    _run_apply_manifest(_generate_ingress_yaml(
                        name=workload_name,
                        namespace=request.namespace,
                        service_name=service_name,
                        agent_port=AGENT_DEFAULT_PORT,
                    ))
                    await asyncio.sleep(10)
                    ingress_host = _run_get_url(workload_name, request.namespace)
                    eks_public_url = f"https://{ingress_host}/{workload_name}"
                    probe_url = eks_public_url
                    url_for_litellm = request.agent_public_url or eks_public_url
                    logger.info("[DEPLOY] Ingress URL: %s", eks_public_url)
                else:
                    # Local: persistent port-forward so host-side LiteLLM can reach agent
                    local_port = ensure_agent_port_forward(
                        agent_id=request.agent_id,
                        service_name=service_name,
                        namespace=request.namespace,
                        agent_port=AGENT_DEFAULT_PORT,
                    )
                    await asyncio.sleep(2)
                    probe_url = f"http://localhost:{local_port}"
                    url_for_litellm = request.agent_public_url or probe_url
                    logger.info("[DEPLOY] Port-forward: localhost:%d → %s", local_port, service_name)

                response = await _register_with_litellm(
                    probe_url=probe_url,
                    registered_agent_url=url_for_litellm,
                    litellm_url=litellm_url,
                    litellm_api_key=litellm_api_key,
                    litellm_model_name=request.litellm_model_name,
                    health_timeout=request.health_timeout,
                )
                registered_agent_url = response.get("registered_agent_url", "")
                reg_extra: dict[str, Any] = {"response": response}
                if request.deploy_mode != "eks":
                    reg_extra["local_port"] = local_port  # type: ignore[assignment]
                registration = {
                    "status": "registered",
                    "litellm_url": litellm_url,
                    "registered_agent_url": registered_agent_url,
                    **reg_extra,
                }
            except Exception as exc:
                logger.error("[DEPLOY] LiteLLM registration failed for '%s': %s", request.agent_id, exc)
                if request.deploy_mode != "eks":
                    stop_agent_port_forward(request.agent_id)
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
    logger.info("[DEPLOY] Received deploy request: agent_id=%s image=%s mode=%s",
                request.agent_id, request.image_name, request.deploy_mode)
    try:
        result = await _deploy(request)
        return DeployResponse(**result)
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
