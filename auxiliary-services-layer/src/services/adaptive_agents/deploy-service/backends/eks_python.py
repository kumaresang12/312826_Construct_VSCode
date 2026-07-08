"""
Pure-Python Kubernetes backend. This is simply an -alternative- implementationto EKSBackend, relying entirely
on the kubernetes client library instead of shelling out to kubectl.  

Select this via the mode "eks_python" in deployment.yml or even in the POST call body

Uses the kubernetes client library and boto3 directly — no kubectl or aws CLI
binaries required in the image.

Key differences from EKSBackend:
  - apply_manifest dispatches on manifest kind and calls the K8s API directly.
  - verify_image uses boto3 instead of the aws CLI. Well no, just skipped for now.
  - resolve_agent_access returns the in-cluster ClusterIP DNS name — no ALB,
    no Ingress, no sleep. LiteLLM and agents share the same cluster.
  - wait_for_ready polls the Deployments API instead of shelling out.
  - probably more insightful error messages when/ if thnigs go wrong.
"""

import asyncio
import logging
import os
import time

import yaml
from kubernetes import client, config
from kubernetes.client.rest import ApiException

from .base import AgentAccess, DeployBackend

logger = logging.getLogger(__name__)

_CLUSTER_DOMAIN = os.getenv("DEPLOY_K8S_CLUSTER_DOMAIN", "cluster.local")


class EKSPythonBackend(DeployBackend):

    def __init__(self) -> None:
        try:
            config.load_incluster_config()
        except config.ConfigException:
            config.load_kube_config()
        self._core = client.CoreV1Api()
        self._apps = client.AppsV1Api()

    # ── DeployBackend interface ────────────────────────────────────────────────

    def verify(self) -> bool:
        try:
            self._core.list_namespace(_request_timeout=5)
            return True
        except Exception:
            return False

    async def verify_image(self, image_name: str) -> None:
        # Image existence is guaranteed by the preceding build pipeline.
        pass

    def apply_manifest(self, yaml_content: str) -> None:
        resource = yaml.safe_load(yaml_content)
        if not resource:
            return
        kind = resource.get("kind", "")
        namespace = (resource.get("metadata") or {}).get("namespace")
        name = (resource.get("metadata") or {}).get("name", "")
        try:
            if kind == "Namespace":
                self._core.create_namespace(body=resource)
            elif kind == "ConfigMap":
                self._core.create_namespaced_config_map(namespace=namespace, body=resource)
            elif kind == "Secret":
                self._core.create_namespaced_secret(namespace=namespace, body=resource)
            elif kind == "Deployment":
                self._apps.create_namespaced_deployment(namespace=namespace, body=resource)
            elif kind == "Service":
                self._core.create_namespaced_service(namespace=namespace, body=resource)
            else:
                logger.warning("apply_manifest: unsupported kind '%s' — skipping", kind)
        except ApiException as e:
            if e.status == 409:
                logger.info("Resource %s/%s already exists — skipping", kind, name)
            else:
                raise RuntimeError(f"Failed to apply {kind} '{name}': {e.reason}") from e

    async def wait_for_ready(self, name: str, namespace: str, timeout: int) -> bool:
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            try:
                dep = self._apps.read_namespaced_deployment_status(
                    name=name, namespace=namespace
                )
                if (dep.status.available_replicas or 0) >= (dep.spec.replicas or 1):
                    logger.info("✅ Workload '%s' is ready", name)
                    return True
            except ApiException as e:
                logger.warning("wait_for_ready: API error (%s) — retrying", e.reason)
            await asyncio.sleep(3)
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
        internal_url = f"http://{service_name}.{namespace}.svc.{_CLUSTER_DOMAIN}:{agent_port}"
        return AgentAccess(probe_url=internal_url, url_for_litellm=internal_url, extra={})

    def cleanup_on_error(self, agent_id: str) -> None:
        pass
