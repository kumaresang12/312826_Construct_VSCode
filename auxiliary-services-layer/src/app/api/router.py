"""API router — registers all v1 routes."""

from fastapi import APIRouter

from .token_exchange import router as token_exchange_router
from .v1 import adaptive_agents, auth, health, tenancy, upload

api_router = APIRouter()

# Auth routes — no /v1 prefix so the extension can call /auth/* and /token/*
api_router.include_router(auth.router, prefix="/auth", tags=["Auth"])
api_router.include_router(token_exchange_router, prefix="/token", tags=["Token Exchange"])

# Tenancy — client list + scope token issuance + JWKS for IH verification
api_router.include_router(tenancy.router, prefix="/tenancy", tags=["Tenancy"])

# Health check
api_router.include_router(health.router, prefix="/v1/health", tags=["Health"])

# File upload — stores text files in S3 for future EM ingestion
api_router.include_router(upload.router, prefix="/v1/upload", tags=["File Upload"])

# Adaptive Agents — create, build, deploy, and test agents
api_router.include_router(adaptive_agents.router, prefix="/v1/adaptive-agents", tags=["Adaptive Agents"])
