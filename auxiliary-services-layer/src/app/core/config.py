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
    # Local testing only — set to http://localhost:4566 for LocalStack.
    # Leave empty (or unset) in all non-local environments.
    s3_endpoint_url: str = Field(default="")

    # Database — PostgreSQL via asyncpg
    database_url: str = Field(default="")
    db_host: str = Field(default="localhost")
    db_port: int = Field(default=5432)
    db_name: str = Field(default="")
    db_user: str = Field(default="")
    db_password: str = Field(default="")
    db_adapter_type: str = Field(default="aws_rds_postgres")

    model_config = {"env_file": ".env", "extra": "ignore"}


settings = Settings()
