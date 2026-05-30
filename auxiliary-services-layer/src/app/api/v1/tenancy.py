"""
Tenancy endpoints — thin HTTP layer over services.tenancy.

GET  /tenancy/clients       — list clients available to the authenticated user
POST /tenancy/scope-token   — issue a signed RS256 scope JWT for the chosen client
GET  /tenancy/jwks          — ASL public key for IH to verify scope tokens locally
"""

from __future__ import annotations

import logging
import time

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel

from services.keycloak.dependency import TokenClaims, get_token_claims
from services import tenancy as tenancy_svc

logger = logging.getLogger(__name__)

router = APIRouter()


class ScopeTokenRequest(BaseModel):
    """Body for POST /tenancy/scope-token."""

    client_id: str


class ScopeTokenResponse(BaseModel):
    """Signed scope JWT and its remaining lifetime in seconds."""

    scope_token: str
    expires_in: int


@router.get("/clients")
async def list_clients(
    token_claims: TokenClaims = Depends(get_token_claims),
) -> dict:
    """Return the clients available to the authenticated user."""
    clients = tenancy_svc.get_clients_for_user(token_claims.user_id)
    return {
        "sub": token_claims.user_id,
        "clients": [
            {
                "client_id": c["client_id"],
                "client_name": c["client_name"],
                "industry": c["industry"],
            }
            for c in clients
        ],
    }


@router.post("/scope-token", response_model=ScopeTokenResponse)
async def issue_scope_token(
    body: ScopeTokenRequest,
    token_claims: TokenClaims = Depends(get_token_claims),
) -> ScopeTokenResponse:
    """Issue a signed scope JWT for the chosen client.

    IH verifies this token locally — no per-request ASL call needed.
    """
    try:
        token, expires_at = tenancy_svc.issue_scope_token(token_claims.user_id, body.client_id)
    except ValueError:
        raise HTTPException(
            status_code=403,
            detail=f"Client '{body.client_id}' is not available to your account.",
        )
    return ScopeTokenResponse(scope_token=token, expires_in=max(0, expires_at - int(time.time())))


@router.get("/jwks")
async def get_jwks() -> dict:
    """Return the ASL public key in JWKS format. No auth required — public key is not secret."""
    return tenancy_svc.JWKS_DOCUMENT
