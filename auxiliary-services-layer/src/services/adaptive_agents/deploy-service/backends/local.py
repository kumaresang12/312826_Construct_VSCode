"""
Minikube (local) deployment backend.

Differences from EKS:
  - Verifies images via HTTP HEAD against the local Docker registry.
  - Rewrites image refs: localhost: → LOCAL_K8S_BRIDGE_HOST:
  - Rewrites LLM_API_BASE secret: localhost → LOCAL_K8S_BRIDGE_HOST
  - Opens a persistent kubectl port-forward so host-side LiteLLM can reach the agent.
"""

import asyncio
import atexit
import logging
import os
import socket
import subprocess
import time
from pathlib import Path

import httpx

from .base import AgentAccess, DeployBackend

LOCAL_K8S_BRIDGE_HOST = os.getenv("LOCAL_K8S_BRIDGE_HOST", "host.minikube.internal")

logger = logging.getLogger(__name__)

_SCRIPTS = Path(__file__).resolve().parent.parent / "scripts" / "local"

# agent_id → (local_port, Popen). Module-level singleton; one process per container.
_PORT_FORWARDS: dict[str, tuple[int, subprocess.Popen]] = {}


class MinikubeBackend(DeployBackend):

    # ── DeployBackend interface ────────────────────────────────────────────────

    def verify(self) -> bool:
        try:
            subprocess.run(
                [str(_SCRIPTS / "verify.sh")],
                capture_output=True, text=True, check=True, timeout=10,
            )
            return True
        except Exception:
            return False

    async def verify_image(self, image_name: str) -> None:
        # Verify image exists in local registry.
        # NOTE: Do NOT rewrite localhost here - deploy-service runs on host, not in Minikube.
        # Image rewriting for pods happens in rewrite_image() method.
        check_name = image_name
        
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
                    headers={
                        "Accept": (
                            "application/vnd.docker.distribution.manifest.v2+json, "
                            "application/vnd.oci.image.manifest.v1+json"
                        )
                    },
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
                logger.warning(
                    "Registry returned HTTP %s for %s — proceeding", resp.status_code, url
                )
        except httpx.RequestError as exc:
            logger.warning(
                "Could not reach registry to verify '%s': %s — proceeding", image_name, exc
            )

    def apply_manifest(self, yaml_content: str) -> None:
        try:
            subprocess.run(
                [str(_SCRIPTS / "apply.sh")],
                input=yaml_content,
                capture_output=True, text=True, check=True, timeout=30,
            )
        except subprocess.CalledProcessError as e:
            raise RuntimeError(f"Manifest apply failed: {e.stderr}") from e

    async def wait_for_ready(self, name: str, namespace: str, timeout: int) -> bool:
        start = time.time()
        while time.time() - start < timeout:
            try:
                result = subprocess.run(
                    [str(_SCRIPTS / "wait-ready.sh"), name, namespace, "10"],
                    capture_output=True, text=True, timeout=15,
                )
                if result.returncode == 0:
                    logger.info("✅ Workload '%s' is ready", name)
                    return True
            except subprocess.TimeoutExpired:
                pass
            await asyncio.sleep(2)
        logger.error("❌ Timeout waiting for workload '%s' to be ready", name)
        return False

    def rewrite_image(self, image_name: str) -> str:
        if image_name.startswith("localhost:"):
            rewritten = image_name.replace("localhost:", f"{LOCAL_K8S_BRIDGE_HOST}:", 1)
            logger.info(
                "[DEPLOY] Rewrote image ref for Minikube: %s → %s", image_name, rewritten
            )
            return rewritten
        if image_name.startswith("127.0.0.1:"):
            rewritten = image_name.replace("127.0.0.1:", f"{LOCAL_K8S_BRIDGE_HOST}:", 1)
            logger.info(
                "[DEPLOY] Rewrote image ref for Minikube: %s → %s", image_name, rewritten
            )
            return rewritten
        return image_name

    def rewrite_secrets(self, secrets: dict[str, str]) -> dict[str, str]:
        result = dict(secrets)
        if "LLM_API_BASE" in result:
            original = result["LLM_API_BASE"]
            # Pods can't resolve host.minikube.internal DNS, use actual IP
            # Get the IP via minikube ssh or use 192.168.5.2 (typical default)
            try:
                # Try to get the actual IP from Minikube
                ip_output = subprocess.run(
                    ["minikube", "ssh", "getent hosts host.minikube.internal"],
                    capture_output=True, text=True, timeout=5
                )
                if ip_output.returncode == 0:
                    minikube_host_ip = ip_output.stdout.split()[0]
                else:
                    minikube_host_ip = "192.168.5.2"  # fallback
            except Exception:
                minikube_host_ip = "192.168.5.2"  # fallback
                
            if "localhost" in original or LOCAL_K8S_BRIDGE_HOST in original:
                result["LLM_API_BASE"] = (
                    original.replace("localhost", minikube_host_ip, 1)
                    .replace(LOCAL_K8S_BRIDGE_HOST, minikube_host_ip, 1)
                )
                logger.info(
                    "[DEPLOY] Rewrote LLM_API_BASE for Minikube pods: %s → %s",
                    original,
                    result["LLM_API_BASE"],
                )
        return result

    async def resolve_agent_access(
        self,
        *,
        agent_id: str,
        workload_name: str,
        service_name: str,
        namespace: str,
        agent_port: int,
        agent_public_url: str | None,
    ) -> AgentAccess:
        local_port = self._ensure_port_forward(agent_id, service_name, namespace, agent_port)
        await asyncio.sleep(2)
        probe_url = f"http://localhost:{local_port}"
        url_for_litellm = agent_public_url or probe_url
        logger.info("[DEPLOY] Port-forward: localhost:%d → %s", local_port, service_name)
        return AgentAccess(
            probe_url=probe_url,
            url_for_litellm=url_for_litellm,
            extra={"local_port": local_port},
        )

    def cleanup_on_error(self, agent_id: str) -> None:
        _stop_port_forward(agent_id)

    # ── Port-forward lifecycle ─────────────────────────────────────────────────

    def _ensure_port_forward(
        self, agent_id: str, service_name: str, namespace: str, agent_port: int
    ) -> int:
        _stop_port_forward(agent_id)
        local_port = _find_free_port()
        proc = _start_port_forward(service_name, local_port, agent_port, namespace)
        if not proc:
            raise RuntimeError(f"Failed to start port-forward to service '{service_name}'")
        _PORT_FORWARDS[agent_id] = (local_port, proc)
        return local_port


# ── Module-level port-forward helpers ─────────────────────────────────────────
# Free functions so the atexit handler can call them without needing an instance.


def _find_free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def _start_port_forward(
    service_name: str, local_port: int, remote_port: int, namespace: str
) -> subprocess.Popen | None:
    try:
        proc = subprocess.Popen(
            [
                str(_SCRIPTS / "port-forward.sh"),
                service_name,
                str(local_port),
                str(remote_port),
                namespace,
            ],
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
        )
        time.sleep(2)
        if proc.poll() is not None:
            _, stderr = proc.communicate()
            logger.error("Port-forward failed immediately: %s", stderr)
            return None
        logger.info(
            "✅ Port-forward: %d → %s:%d (ns=%s)",
            local_port, service_name, remote_port, namespace,
        )
        return proc
    except Exception as exc:
        logger.error("Failed to start port-forward: %s", exc)
        return None


def _stop_port_forward(agent_id: str) -> None:
    entry = _PORT_FORWARDS.pop(agent_id, None)
    if entry is None:
        return
    _, proc = entry
    if proc and proc.poll() is None:
        proc.terminate()
        try:
            proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            proc.kill()
    logger.info("Stopped port-forward for agent '%s'", agent_id)


def _cleanup_all_port_forwards() -> None:
    for agent_id in list(_PORT_FORWARDS.keys()):
        _stop_port_forward(agent_id)


atexit.register(_cleanup_all_port_forwards)
