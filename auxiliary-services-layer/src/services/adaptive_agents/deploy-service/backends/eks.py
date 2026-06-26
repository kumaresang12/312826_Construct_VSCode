"""
EKS deployment backend.

Differences from Minikube:
  - Verifies images via AWS ECR (aws ecr describe-images).
  - No image or secret rewrites needed (ECR URL and LiteLLM are already reachable).
  - Creates an ALB Ingress resource and polls for the public hostname instead of
    using a port-forward.
  - cleanup_on_error is a no-op (no persistent processes to tear down).
"""

import asyncio
import logging
import subprocess
import time
from pathlib import Path

from .base import AgentAccess, DeployBackend

logger = logging.getLogger(__name__)

_SCRIPTS = Path(__file__).resolve().parent.parent / "scripts" / "eks"


class EKSBackend(DeployBackend):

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
                capture_output=True, text=True, timeout=30,
            )
            if result.returncode == 0:
                logger.info("✅ Image verified in ECR: %s", image_name)
            elif "ImageNotFoundException" in result.stderr or "does not exist" in result.stderr:
                raise RuntimeError(
                    f"Image not found in ECR: {image_name}\n{result.stderr.strip()}"
                )
            else:
                logger.warning(
                    "ECR check returned %s: %s — proceeding",
                    result.returncode,
                    result.stderr.strip(),
                )
        except FileNotFoundError:
            logger.warning("aws CLI not found — skipping ECR image verification")
        except subprocess.TimeoutExpired:
            logger.warning("ECR image verification timed out — proceeding")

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
        return image_name

    def rewrite_secrets(self, secrets: dict[str, str]) -> dict[str, str]:
        return dict(secrets)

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
        # Import here to avoid a circular dependency: eks.py ← manifests ← main
        import manifests

        self.apply_manifest(
            manifests.generate_ingress_yaml(
                name=workload_name,
                namespace=namespace,
                service_name=service_name,
                agent_port=agent_port,
            )
        )
        # ALB provisioning takes ~10 s before the hostname appears.
        await asyncio.sleep(10)

        ingress_host = self._get_ingress_url(workload_name, namespace)
        eks_public_url = f"https://{ingress_host}/{workload_name}"
        url_for_litellm = agent_public_url or eks_public_url
        logger.info("[DEPLOY] Ingress URL: %s", eks_public_url)
        return AgentAccess(
            probe_url=eks_public_url,
            url_for_litellm=url_for_litellm,
            extra={},
        )

    def cleanup_on_error(self, agent_id: str) -> None:
        pass  # No persistent resources to release in EKS mode.

    # ── Private helpers ────────────────────────────────────────────────────────

    def _get_ingress_url(self, name: str, namespace: str) -> str:
        try:
            result = subprocess.run(
                [str(_SCRIPTS / "get-url.sh"), name, namespace],
                capture_output=True, text=True, check=True, timeout=15,
            )
            hostname = result.stdout.strip()
            if not hostname:
                raise RuntimeError(
                    f"get-url.sh returned empty output for '{name}' — "
                    "the ALB may still be provisioning"
                )
            return hostname
        except subprocess.CalledProcessError as e:
            raise RuntimeError(f"Failed to get workload URL: {e.stderr}") from e
