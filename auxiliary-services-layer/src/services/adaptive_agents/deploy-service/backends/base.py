"""
Abstract base class for deploy backends.

Each backend encapsulates everything platform-specific:
  - connectivity verification
  - image existence check
  - manifest apply
  - readiness polling
  - image/secret hostname rewrites
  - network access setup (port-forward or ALB ingress)
  - error cleanup

Adding a new target environment means adding a new subclass here —
main.py never needs to be touched.
"""

from abc import ABC, abstractmethod
from dataclasses import dataclass, field
from typing import Any


@dataclass
class AgentAccess:
    """URLs and extra fields returned by resolve_agent_access."""

    probe_url: str
    """URL this service uses to health-check the agent and fetch its AgentCard."""

    url_for_litellm: str
    """URL registered with LiteLLM (may differ from probe_url in EKS)."""

    extra: dict[str, Any] = field(default_factory=dict)
    """Additional fields merged into the registration response (e.g. local_port)."""


class DeployBackend(ABC):
    """Contract every deployment backend must fulfil."""

    @abstractmethod
    def verify(self) -> bool:
        """Return True if the deploy target is reachable; False otherwise."""

    @abstractmethod
    async def verify_image(self, image_name: str) -> None:
        """Raise RuntimeError if the image is not found in the target registry."""

    @abstractmethod
    def apply_manifest(self, yaml_content: str) -> None:
        """Apply a YAML manifest to the target platform. Raises RuntimeError on failure."""

    @abstractmethod
    async def wait_for_ready(self, name: str, namespace: str, timeout: int) -> bool:
        """Poll until the named workload is ready. Returns False on timeout."""

    @abstractmethod
    def rewrite_image(self, image_name: str) -> str:
        """Return the image reference as it must appear inside the cluster."""

    @abstractmethod
    def rewrite_secrets(self, secrets: dict[str, str]) -> dict[str, str]:
        """Return a copy of secrets with any platform-specific value rewrites applied."""

    @abstractmethod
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
        Arrange network access to the deployed agent.

        Local mode: starts a kubectl port-forward, returns localhost URL.
        EKS mode:   applies an ALB ingress, polls for the hostname, returns public URL.
        """

    @abstractmethod
    def cleanup_on_error(self, agent_id: str) -> None:
        """Release any network resources allocated during resolve_agent_access."""
