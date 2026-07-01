"""Pydantic models for adaptive agent builder.

Lifted from POC builder implementation with enhanced type safety.
"""

import re
from typing import Any, Literal

from pydantic import BaseModel, Field, field_validator

from app.core.config import settings


class ToolParameter(BaseModel):
    """Tool parameter definition."""

    name: str = Field(description="Parameter name (must be valid Python identifier)")
    type: str = Field(description="Parameter type: str, int, float, bool, dict, list")
    description: str = Field(description="Parameter description")

    @field_validator("name")
    @classmethod
    def validate_name(cls, v: str) -> str:
        """Validate parameter name is a valid Python identifier."""
        if not re.match(r"^[A-Za-z_][A-Za-z0-9_]*$", v):
            raise ValueError(f"Invalid parameter name: {v}")
        return v


class Tool(BaseModel):
    """Tool definition for agent capabilities."""

    name: str = Field(description="Tool name (must be valid Python identifier)")
    description: str = Field(description="Tool description")
    parameters: list[ToolParameter] = Field(default_factory=list, description="Tool parameters")

    @field_validator("name")
    @classmethod
    def validate_name(cls, v: str) -> str:
        """Validate tool name is a valid Python identifier."""
        if not re.match(r"^[A-Za-z_][A-Za-z0-9_]*$", v):
            raise ValueError(f"Invalid tool name: {v}")
        return v


class AgentConfig(BaseModel):
    """Agent metadata configuration."""

    id: str = Field(description="Agent identifier (must be valid Python identifier)")
    domain: str = Field(description="Agent domain (must be valid Python identifier)")
    name: str = Field(description="Agent display name")
    description: str = Field(description="Agent description")
    provider: dict[str, str] = Field(default_factory=dict, description="Provider organization info")

    @field_validator("id", "domain")
    @classmethod
    def validate_identifier(cls, v: str) -> str:
        """Validate identifier is a valid Python identifier."""
        if not re.match(r"^[A-Za-z_][A-Za-z0-9_]*$", v):
            raise ValueError(f"Invalid identifier: {v}")
        return v


class ServerConfig(BaseModel):
    """Server binding configuration."""

    bind_host: str = Field(default="0.0.0.0", description="Host to bind server")
    public_host: str = Field(description="Public hostname for agent URL")
    port: int = Field(description="Port number for agent server")


class SkillConfig(BaseModel):
    """Skill definition for agent capabilities."""

    id: str = Field(description="Skill identifier (must be valid Python identifier)")
    name: str = Field(description="Skill display name")
    description: str = Field(description="Skill description")
    tags: list[str] = Field(description="Skill tags for discovery")
    examples: list[str] = Field(description="Example prompts/use cases")

    @field_validator("id")
    @classmethod
    def validate_id(cls, v: str) -> str:
        """Validate skill ID is a valid Python identifier."""
        if not re.match(r"^[A-Za-z_][A-Za-z0-9_]*$", v):
            raise ValueError(f"Invalid skill ID: {v}")
        return v


class RuntimeConfig(BaseModel):
    """Runtime configuration for agent execution."""

    system_prompt: str = Field(description="System prompt for agent LLM")


class Config(BaseModel):
    """Complete agent configuration."""

    agent: AgentConfig
    server: ServerConfig
    skills: list[SkillConfig] = Field(
        min_length=1, description="One or more skills advertised by the agent"
    )
    runtime: RuntimeConfig
    runtime_secrets: dict[str, str] = Field(
        default_factory=dict, 
        description="Runtime secrets (LLM_MODEL, AWS credentials, etc.)"
    )
    tools: list[Tool] = Field(default_factory=list, description="Optional tool definitions")


# ── API Request/Response Models ──────────────────────────────────────────────


class CreateAgentRequest(BaseModel):
    """Request to create a new agent from configuration."""

    config: dict[str, Any] = Field(description="Agent configuration (validated against Config schema)")
    overwrite: bool = Field(default=True, description="Overwrite existing agent folder if present")
    store_s3: bool = Field(default=True, description="Upload generated agent code to S3 under S3_AGENT_PREFIX")
    in_memory_rendering: bool = Field(default=True, description="When True, generate files in memory and stream directly to S3 (no tmp folder). When False, write to tmp first then upload.")
    agent_framework: Literal["langgraph", "adk"] = Field(default="langgraph", description="Agent framework for the generated agent: 'langgraph' (LangGraph + LiteLLM, default) or 'adk' (Google ADK)")


class CreateFromAgentCardRequest(BaseModel):
    """Request to create an agent from an A2A AgentCard."""

    agent_card: dict[str, Any] = Field(description="A2A AgentCard as produced by IH's a2a_adapter")
    overwrite: bool = Field(default=True, description="Overwrite existing agent folder if present")
    store_s3: bool = Field(default=True, description="Upload generated agent code to S3 under S3_AGENT_PREFIX")
    in_memory_rendering: bool = Field(default=True, description="When True, generate files in memory and stream directly to S3 (no tmp folder). When False, write to tmp first then upload.")
    agent_framework: Literal["langgraph", "adk"] = Field(default="langgraph", description="Agent framework for the generated agent: 'langgraph' (LangGraph + LiteLLM, default) or 'adk' (Google ADK)")


class CreateAgentResponse(BaseModel):
    """Response from agent creation."""

    agent_id: str = Field(description="Agent ID (use this for BUILD and DEPLOY requests)")
    output_folder: str = Field(description="Relative path to generated agent folder")
    output_path: str | None = Field(default=None, description="Absolute path to generated agent folder (None when in_memory_rendering=True)")
    agent_url: str = Field(description="Agent URL (http://host:port)")
    docker_image: str = Field(description="Docker image name")
    s3_prefix: str | None = Field(default=None, description="S3 key prefix where agent files were uploaded (set when store_s3=True)")


class BuildAgentRequest(BaseModel):
    """Request to build Docker image for an agent."""

    agent_id: str = Field(description="Agent ID (code must already exist in S3)")


class BuildAgentResponse(BaseModel):
    """Response from agent Docker build."""

    image_name: str = Field(description="Full Docker image reference with tag")
    build_id: str = Field(description="Unique build identifier (8-char hex)")
    build_output: str = Field(description="Docker build command output")


class DeployAgentRequest(BaseModel):
    """Request to deploy an agent to Kubernetes.

    Starting point: image_name is the full image reference returned by the /build
    endpoint (e.g. ``localhost:5000/adaptive-agents/<agent_id>:<build_id>`` or an
    ECR URI).  The agent port is always 8000 — hardcoded in the generated agent
    template — so callers do not need to supply it.
    """

    agent_id: str = Field(description="Agent ID (used for K8s resource names)")
    image_name: str = Field(description="Full Docker image reference with tag (output of /build endpoint)")
    namespace: str = Field(default_factory=lambda: settings.deploy_default_namespace, description="Target namespace")
    deploy_mode: str = Field(default_factory=lambda: settings.deploy_default_mode, description="Deployment strategy: 'local' (Minikube + port-forward) or 'eks' (ALB Ingress for public access)")
    runtime_secrets: dict[str, str] | None = Field(default=None, description="Runtime secrets for K8s Secret (LLM keys, AWS creds, etc)")
    env_config: dict[str, str] | None = Field(default=None, description="Non-secret environment config for K8s ConfigMap")

    # ── LiteLLM proxy registration ────────────────────────────────────────────
    # After deploy, the agent is registered with a LiteLLM proxy so it can be
    # invoked through LiteLLM's agent API. All fields are optional and fall back
    # to the server's builder_litellm_* settings.
    register_to_litellm: bool = Field(default=True, description="Whether to register the deployed agent with a LiteLLM proxy")
    litellm_url: str | None = Field(default=None, description="LiteLLM proxy base URL (e.g. http://host.docker.internal:4000); defaults to BUILDER_LITELLM_BASE_URL")
    litellm_api_key: str | None = Field(default=None, description="Bearer token for the LiteLLM admin API; defaults to BUILDER_LITELLM_API_KEY")
    litellm_model_name: str | None = Field(default=None, description="Model alias to register in LiteLLM; defaults to 'a2a/<agent_name>'")
    agent_public_url: str | None = Field(default=None, description="Optional override for the URL registered with LiteLLM. When omitted, the ASL establishes a persistent port-forward and auto-registers http://localhost:<port>")
    health_timeout: int = Field(default=120, description="Seconds to wait for the deployed agent to become healthy before registering")


class DeployAgentResponse(BaseModel):
    """Response from agent deployment."""

    image_name: str = Field(description="Docker image name")
    deployment_name: str = Field(description="Kubernetes Deployment name")
    service_name: str = Field(description="Kubernetes Service name")
    namespace: str = Field(default="adaptive-agents", description="Kubernetes namespace")
    agent_url: str = Field(description="Agent URL (Service DNS or port-forward)")
    registration: dict[str, Any] = Field(description="Agent registration response")
    registered_agent_url: str = Field(
        default="",
        description="URL LiteLLM has stored for the agent — read back from GET /v1/agents after registration",
    )


class TestAgentRequest(BaseModel):
    """Request to test an agent via A2A JSON-RPC."""

    agent_url: str = Field(description="Public URL of the agent (e.g. http://localhost:54210/)")
    test_message: str = Field(description="Text message to send to the agent")
    timeout: int = Field(default=60, description="HTTP timeout in seconds")


class TestAgentResponse(BaseModel):
    """Response from agent test."""

    agent_url: str = Field(description="Agent URL tested")
    request_message: str = Field(description="Message sent to agent")
    response_text: str = Field(description="Agent response text")
    raw_response: dict[str, Any] = Field(description="Complete A2A JSON-RPC response")


class DownloadExtractRequest(BaseModel):
    """Request to download and extract an agent tarball from S3."""

    agent_id: str = Field(description="Agent identifier used to locate the tarball on S3")


class DownloadExtractResponse(BaseModel):
    """Response containing the extracted agent files."""

    agent_id: str = Field(description="Agent identifier (UUID)")
    agent_name: str = Field(default="", description="Agent display name from config.json — used by the FE as the workspace folder name")
    files: dict[str, str] = Field(
        description="Mapping of relative file path to UTF-8 file content"
    )
