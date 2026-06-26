"""Application configuration loaded from environment variables."""

from pydantic import Field
from pydantic_settings import BaseSettings


class Settings(BaseSettings):
    """Settings for the Canvas Extension ASL (Auxiliary Service Layer)."""

    # App
    app_name: str = Field(default="canvas-asl")  # auxiliary-services-layer
    environment: str = Field(default="dev")
    debug: bool = Field(default=False)
    version: str = Field(default="0.1.0")

    # Server
    server_host: str = Field(default="0.0.0.0")
    server_port: int = Field(default=8001)
    log_level: str = Field(default="INFO")

    # Keycloak — token validation + OBO exchange
    keycloak_url: str = Field(default="")
    keycloak_realm: str = Field(default="")
    keycloak_client_id: str = Field(default="")
    keycloak_client_secret: str = Field(default="")
    keycloak_verify_ssl: bool = Field(default=True)

    # S3 — file upload storage
    aws_access_key_id: str = Field(default="")
    aws_secret_access_key: str = Field(default="")
    aws_region: str = Field(default="us-east-1")
    s3_bucket_name: str = Field(default="")
    s3_key_prefix: str = Field(default="canvas-uploads")
    s3_agent_prefix: str = Field(default="construct-adaptive-agent-uploads")
    # Local testing only — set to http://localhost:4566 for LocalStack.
    # Leave empty (or unset) in all non-local environments.
    s3_endpoint_url: str = Field(default="")

    # Integration Hub — connection settings (reused across ASL services)
    ih_url: str = Field(default="http://localhost:8002")
    ih_tenant_id: str = Field(default="ihtenant1")
    ih_audience: str = Field(default="integration-hub-backend-core")

    # Adaptive Agent Builder — agent generation and deployment
    builder_litellm_base_url: str = Field(default="http://host.docker.internal:4000")
    builder_litellm_api_key: str = Field(default="sk-local-test")
    builder_litellm_default_model: str = Field(default="claude-4-6-sonnet")

    # Adaptive Agent Build Service — separate service for Docker builds
    build_service_url: str = Field(default="http://localhost:8003")
    agent_registry: str = Field(default="localhost:5000/adaptive-agents")

    # Adaptive Agent Deploy Service — separate service for K8s deployments
    deploy_service_url: str = Field(default="http://localhost:8004")
    deploy_default_mode: str = Field(default="local")
    deploy_default_namespace: str = Field(default="adaptive-agents")

    model_config = {"env_file": ".env", "extra": "ignore"}


settings = Settings()
