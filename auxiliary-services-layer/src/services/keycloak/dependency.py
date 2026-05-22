"""
FastAPI security dependency for the Canvas Extension ASL.

Validates the incoming Bearer token from the VS Code extension
using validate_token() and returns a TokenClaims object that
endpoint handlers consume to get user/realm identity and the
raw token string for downstream OBO exchange.

Usage::

    from auth import TokenClaims, get_token_claims

    @router.post("/v1/chat/completions/stream")
    async def stream(
        token_claims: TokenClaims = Depends(get_token_claims),
    ):
        ih_token = exchange_token(token_claims.token_str, "integration-hub-backend-core")
"""

import logging
from dataclasses import dataclass, field

from fastapi import Depends, HTTPException, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer

from .keycloak import (
    KEYCLOAK_ENABLED,
    validate_token,
)

logger = logging.getLogger(__name__)

_bearer = HTTPBearer(auto_error=True)
_bearer_optional = HTTPBearer(auto_error=False)


@dataclass
class TokenClaims:
    """Verified JWT claims extracted from the incoming Bearer token.

    Attributes:
        realm_id:  Keycloak realm resolved from the JWT issuer.
        user_id:   Subject identifier (sub claim).
        token_str: Raw JWT string — kept for downstream OBO exchange calls.
        raw:       Full decoded JWT payload.
    """

    realm_id: str
    user_id: str
    token_str: str
    raw: dict = field(repr=False)


def _extract_realm(payload: dict) -> str:
    """Resolve realm from JWT: explicit 'realm' claim → 'tid' → issuer URL."""
    issuer: str = payload.get("iss", "")
    realm = (
        payload.get("realm")
        or payload.get("tid")
        or (issuer.rstrip("/").split("/realms/")[-1] if "/realms/" in issuer else None)
    )
    return str(realm).strip() if realm else ""


def get_token_claims(
    credentials: HTTPAuthorizationCredentials | None = Depends(
        _bearer if KEYCLOAK_ENABLED else _bearer_optional
    ),
) -> TokenClaims:
    """FastAPI dependency — validates the Bearer token and returns verified claims.

    When KEYCLOAK_ENABLED is false, returns a dummy TokenClaims (local dev only).

    Raises:
        HTTPException 401: Missing/malformed/expired/wrong-audience JWT.
        HTTPException 403: Role check denies the request.
        HTTPException 400: realm_id or user_id cannot be resolved.
    """
    if not KEYCLOAK_ENABLED:
        logger.warning(
            "[AUTH] Keycloak disabled (KEYCLOAK_ENABLED=false). DO NOT use in production."
        )
        return TokenClaims(
            realm_id="local",
            user_id="local-dev-user",
            token_str="",
            raw={},
        )

    if credentials is None:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Authorization header missing",
            headers={"WWW-Authenticate": "Bearer"},
        )

    token = credentials.credentials.strip()
    hint = token[:20] + "..." if len(token) > 20 else token
    logger.info("[AUTH] Validating token (hint: %s)", hint)

    try:
        payload = validate_token(token)
    except ValueError as exc:
        logger.warning("[AUTH] Token validation failed (hint: %s): %s", hint, exc)
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail=str(exc),
            headers={"WWW-Authenticate": "Bearer"},
        ) from exc

    realm_id = _extract_realm(payload)
    user_id = (
        payload.get("sub")
        or payload.get("user_id")
        or payload.get("uid")
        or ""
    )

    if not realm_id:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="realm_id could not be resolved from token claims",
        )
    if not user_id:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="user_id (sub) not found in token claims",
        )

    logger.info("[AUTH] Auth complete — realm: %s, user: %s", realm_id, user_id)
    return TokenClaims(realm_id=realm_id, user_id=user_id, token_str=token, raw=payload)
