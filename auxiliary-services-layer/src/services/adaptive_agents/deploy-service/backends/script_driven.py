"""
Script-driven deployment backend for ALL platforms.

A single backend implementation that handles all deployment targets
(local/Minikube, EKS, AKS, ECS, etc.) by delegating to shell scripts
in scripts/{mode}/.

Adding a new platform requires:
  1. Create scripts/{platform}/ directory with 5 shell scripts
  2. Add one line to backends/__init__.py factory
  3. Set DEPLOY_DEFAULT_MODE env var

No Python changes, no code review, no platform-specific logic in this file.

Special case: Local mode tracks port-forward PIDs in module state since
port-forwards must persist across requests and be cleaned up on error.
"""

import atexit
import asyncio
import logging
import os
import socket
import subprocess
import time
from pathlib import Path

from .base import AgentAccess, DeployBackend

logger = logging.getLogger(__name__)

# Port-forward state for local mode only: agent_id → (local_port, pid)
_PORT_FORWARDS: dict[str, tuple[int, int]] = {}


class ScriptDrivenBackend(DeployBackend):
    """
    Production deployment backend driven entirely by shell scripts.

    All platform-specific logic lives in scripts/{mode}/*.sh. This class
    contains no if/else platform branching — it is identical for EKS, AKS,
    ECS, or any future platform.
    """

    def __init__(self, deploy_mode: str):
        """
        Initialize the backend for a specific deployment mode.

        Args:
            deploy_mode: Platform identifier (e.g., 'eks', 'aks', 'ecs').
                         Must match a directory name in scripts/.
        """
        self.deploy_mode = deploy_mode
        self._scripts = Path(__file__).resolve().parent.parent / "scripts" / deploy_mode

        if not self._scripts.is_dir():
            raise ValueError(
                f"No script directory found for deploy mode '{deploy_mode}' at {self._scripts}"
            )

    # ── DeployBackend interface ────────────────────────────────────────────────

    def verify(self) -> bool:
        """Verify that the deployment target is reachable via verify.sh."""
        script_path = self._scripts / "verify.sh"
        logger.info("[SCRIPT] Calling: %s", script_path)
        try:
            result = subprocess.run(
                [str(script_path)],
                capture_output=True,
                text=True,
                check=True,
                timeout=10,
            )
            logger.info("[SCRIPT] ✓ verify.sh succeeded")
            return True
        except Exception as e:
            logger.warning(
                "[SCRIPT] ✗ verify.sh failed for mode '%s': %s",
                self.deploy_mode,
                e,
            )
            return False

    async def verify_image(self, image_name: str) -> None:
        """
        Verify that the image exists in the target registry via verify-image.sh.

        Raises RuntimeError if the image is not found or the script fails.
        """
        script_path = self._scripts / "verify-image.sh"
        logger.info("[SCRIPT] Calling: %s %s", script_path, image_name)
        try:
            result = subprocess.run(
                [str(script_path), image_name],
                capture_output=True,
                text=True,
                timeout=30,
            )
            if result.returncode == 0:
                logger.info("[SCRIPT] ✓ verify-image.sh succeeded: %s", image_name)
            else:
                # Script failed — parse stderr for helpful error message
                stderr = result.stderr.strip()
                logger.warning("[SCRIPT] ✗ verify-image.sh returned %d: %s", result.returncode, stderr)
                if "not found" in stderr.lower() or "does not exist" in stderr.lower():
                    raise RuntimeError(
                        f"Image not found in registry: {image_name}\n{stderr}"
                    )
                else:
                    logger.warning("Proceeding despite verification warning")
        except FileNotFoundError:
            logger.warning(
                "[SCRIPT] ✗ verify-image.sh not found for mode '%s' — skipping image verification",
                self.deploy_mode,
            )
        except subprocess.TimeoutExpired:
            logger.warning("[SCRIPT] ✗ verify-image.sh timed out — proceeding")

    def apply_manifest(self, yaml_content: str) -> None:
        """Apply a YAML manifest via apply.sh (reads from stdin)."""
        script_path = self._scripts / "apply.sh"
        yaml_preview = yaml_content[:100].replace('\n', ' ') + '...' if len(yaml_content) > 100 else yaml_content.replace('\n', ' ')
        logger.info("[SCRIPT] Calling: %s (stdin: %s)", script_path, yaml_preview)
        try:
            result = subprocess.run(
                [str(script_path)],
                input=yaml_content,
                capture_output=True,
                text=True,
                check=True,
                timeout=30,
            )
            logger.info("[SCRIPT] ✓ apply.sh succeeded")
        except subprocess.CalledProcessError as e:
            logger.error("[SCRIPT] ✗ apply.sh failed: %s", e.stderr)
            raise RuntimeError(f"Manifest apply failed: {e.stderr}") from e

    async def wait_for_ready(self, name: str, namespace: str, timeout: int) -> bool:
        """
        Poll until the workload is ready via wait-ready.sh.

        Returns False on timeout, True on success.
        """
        script_path = self._scripts / "wait-ready.sh"
        logger.info("[SCRIPT] Polling: %s %s %s 10", script_path, name, namespace)
        start = time.time()
        attempt = 0
        while time.time() - start < timeout:
            attempt += 1
            try:
                result = subprocess.run(
                    [str(script_path), name, namespace, "10"],
                    capture_output=True,
                    text=True,
                    timeout=15,
                )
                if result.returncode == 0:
                    logger.info("[SCRIPT] ✓ wait-ready.sh succeeded (attempt %d): workload '%s' is ready", attempt, name)
                    return True
                else:
                    logger.debug("[SCRIPT] wait-ready.sh attempt %d: not ready yet", attempt)
            except subprocess.TimeoutExpired:
                logger.debug("[SCRIPT] wait-ready.sh attempt %d: timed out", attempt)
            await asyncio.sleep(2)

        logger.error("[SCRIPT] ✗ wait-ready.sh failed: timeout after %d attempts for workload '%s'", attempt, name)
        return False

    def rewrite_image(self, image_name: str) -> str:
        """
        Rewrite image URLs if needed (local mode only).

        Local mode: localhost → host.minikube.internal via rewrite-image.sh
        Production: no-op, cloud registries work as-is
        """
        if self.deploy_mode == "local":
            script_path = self._scripts / "rewrite-image.sh"
            logger.info("[SCRIPT] Calling: %s %s", script_path, image_name)
            try:
                env = os.environ.copy()
                env.setdefault("LOCAL_K8S_BRIDGE_HOST", "host.minikube.internal")
                result = subprocess.run(
                    [str(script_path), image_name],
                    capture_output=True,
                    text=True,
                    check=True,
                    timeout=5,
                    env=env,
                )
                rewritten = result.stdout.strip()
                logger.info("[SCRIPT] ✓ rewrite-image.sh: %s → %s", image_name, rewritten)
                return rewritten
            except subprocess.CalledProcessError as e:
                logger.error("[SCRIPT] ✗ rewrite-image.sh failed: %s", e.stderr)
                return image_name
        # Production: no rewrite needed
        return image_name

    def rewrite_secrets(self, secrets: dict[str, str]) -> dict[str, str]:
        """
        Rewrite secret values if needed (local mode only).

        Local mode: localhost → host.minikube.internal in LLM_API_BASE
        Production: no-op, IAM/IRSA handles auth
        """
        result = dict(secrets)

        if self.deploy_mode == "local":
            bridge_host = os.getenv("LOCAL_K8S_BRIDGE_HOST", "host.minikube.internal")
            if "LLM_API_BASE" in result and "localhost" in result["LLM_API_BASE"]:
                original = result["LLM_API_BASE"]
                result["LLM_API_BASE"] = original.replace("localhost", bridge_host, 1)
                logger.info(
                    "[DEPLOY] Rewrote LLM_API_BASE for Minikube: %s → %s",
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
        """
        Resolve agent access URL.

        Local mode: Start port-forward via script, track PID, return localhost URL
        Production: Apply ingress, poll for hostname, return cloud URL
        """
        if self.deploy_mode == "local":
            return await self._resolve_local_access(
                agent_id, workload_name, service_name, namespace, agent_port, agent_public_url
            )
        else:
            return await self._resolve_production_access(
                workload_name, service_name, namespace, agent_port, agent_public_url
            )

    async def _resolve_local_access(
        self,
        agent_id: str,
        workload_name: str,
        service_name: str,
        namespace: str,
        agent_port: int,
        agent_public_url: str | None,
    ) -> AgentAccess:
        """Local mode: start port-forward and track PID."""
        # Stop any existing port-forward for this agent
        self._stop_port_forward(agent_id)

        # Find a free port
        local_port = self._find_free_port()

        # Start port-forward via script
        script_path = self._scripts / "start-port-forward.sh"
        logger.info("[SCRIPT] Calling: %s %s %d %d %s", script_path, service_name, local_port, agent_port, namespace)
        try:
            result = subprocess.run(
                [
                    str(script_path),
                    service_name,
                    str(local_port),
                    str(agent_port),
                    namespace,
                ],
                capture_output=True,
                text=True,
                check=True,
                timeout=10,
            )
            # Script outputs: <local_port> <pid>
            output = result.stdout.strip().split()
            if len(output) != 2:
                raise RuntimeError(f"Invalid script output: {result.stdout}")

            returned_port, pid = int(output[0]), int(output[1])
            _PORT_FORWARDS[agent_id] = (returned_port, pid)

            logger.info(
                "[SCRIPT] ✓ start-port-forward.sh: localhost:%d → %s:%d (ns=%s, pid=%d)",
                returned_port, service_name, agent_port, namespace, pid,
            )

            await asyncio.sleep(2)  # Let port-forward stabilize
            probe_url = f"http://localhost:{returned_port}"
            url_for_litellm = agent_public_url or probe_url

            return AgentAccess(
                probe_url=probe_url,
                url_for_litellm=url_for_litellm,
                extra={"local_port": returned_port},
            )
        except Exception as exc:
            raise RuntimeError(f"Failed to start port-forward: {exc}") from exc

    async def _resolve_production_access(
        self,
        workload_name: str,
        service_name: str,
        namespace: str,
        agent_port: int,
        agent_public_url: str | None,
    ) -> AgentAccess:
        """Production mode: apply ingress and poll for hostname."""
        # Import here to avoid circular dependency
        import manifests

        # Apply ingress/load balancer resource first
        self.apply_manifest(
            manifests.generate_ingress_yaml(
                name=workload_name,
                namespace=namespace,
                service_name=service_name,
                agent_port=agent_port,
            )
        )

        # Cloud load balancer provisioning takes ~10s before hostname appears
        await asyncio.sleep(10)

        # Call get-url.sh to retrieve the hostname
        script_path = self._scripts / "get-url.sh"
        logger.info("[SCRIPT] Calling: %s %s %s", script_path, workload_name, namespace)
        try:
            result = subprocess.run(
                [str(script_path), workload_name, namespace],
                capture_output=True,
                text=True,
                check=True,
                timeout=15,
            )
            hostname = result.stdout.strip()
            if not hostname:
                raise RuntimeError(
                    f"get-url.sh returned empty output for '{workload_name}' — "
                    "the load balancer may still be provisioning"
                )
            logger.info("[SCRIPT] ✓ get-url.sh returned: %s", hostname)
        except subprocess.CalledProcessError as e:
            logger.error("[SCRIPT] ✗ get-url.sh failed: %s", e.stderr)
            raise RuntimeError(f"Failed to get workload URL: {e.stderr}") from e

        # Construct full URL (path-based routing: /workload-name)
        platform_url = f"https://{hostname}/{workload_name}"
        url_for_litellm = agent_public_url or platform_url

        logger.info("[DEPLOY] Platform URL: %s", platform_url)
        return AgentAccess(
            probe_url=platform_url,
            url_for_litellm=url_for_litellm,
            extra={},
        )

    def cleanup_on_error(self, agent_id: str) -> None:
        """
        Clean up resources on deployment error.

        Local mode: Kill port-forward process by PID
        Production: No-op (no persistent subprocess state)
        """
        if self.deploy_mode == "local":
            self._stop_port_forward(agent_id)

    # ── Local mode helpers ─────────────────────────────────────────────────────

    def _find_free_port(self) -> int:
        """Find an available local port."""
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
            s.bind(("127.0.0.1", 0))
            return s.getsockname()[1]

    def _stop_port_forward(self, agent_id: str) -> None:
        """Stop port-forward by calling cleanup.sh with PID."""
        entry = _PORT_FORWARDS.pop(agent_id, None)
        if entry is None:
            return
        _, pid = entry
        script_path = self._scripts / "cleanup.sh"
        logger.info("[SCRIPT] Calling: %s %d", script_path, pid)
        try:
            subprocess.run(
                [str(script_path), str(pid)],
                capture_output=True,
                text=True,
                timeout=5,
            )
            logger.info("[SCRIPT] ✓ cleanup.sh: stopped port-forward for agent '%s' (pid=%d)", agent_id, pid)
        except Exception as exc:
            logger.warning("[SCRIPT] ✗ cleanup.sh failed for '%s': %s", agent_id, exc)


# ── Module cleanup on exit ────────────────────────────────────────────────────


def _cleanup_all_port_forwards() -> None:
    """Stop all port-forwards on process exit (local mode only)."""
    if not _PORT_FORWARDS:
        return

    scripts_local = Path(__file__).resolve().parent.parent / "scripts" / "local"
    for agent_id, (_, pid) in list(_PORT_FORWARDS.items()):
        try:
            subprocess.run(
                [str(scripts_local / "cleanup.sh"), str(pid)],
                capture_output=True,
                text=True,
                timeout=5,
            )
            logger.info("Cleanup: stopped port-forward for '%s' (pid=%d)", agent_id, pid)
        except Exception as exc:
            logger.warning("Cleanup failed for '%s': %s", agent_id, exc)
    _PORT_FORWARDS.clear()


atexit.register(_cleanup_all_port_forwards)
