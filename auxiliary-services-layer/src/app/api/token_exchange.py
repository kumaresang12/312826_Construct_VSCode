"""
Token exchange endpoint — OBO-exchanges a canvas token for a downstream service token.

POST /token/exchange
  Authorization: Bearer <canvas-backend-core token>
  { "audience": "integration-hub-backend-core" }

Returns: { "access_token": "...", "expires_at": 1234567890 }

The ASL validates the incoming canvas token, then uses its own client credentials
to perform Keycloak OBO exchange. The extension caches the returned token per audience.
"""

import logging
import time

from fastapi import APIRouter, HTTPException, Request, status
from pydantic import BaseModel

from services.keycloak.keycloak import TOKEN_EXCHANGE_AUDIENCES, exchange_token, validate_token

logger = logging.getLogger(__name__)

router = APIRouter()


class ExchangeRequest(BaseModel):
    audience: str


class ExchangeResponse(BaseModel):
    access_token: str
    expires_at: int


@router.post("/exchange", response_model=ExchangeResponse, status_code=status.HTTP_200_OK)
async def token_exchange(body: ExchangeRequest, request: Request) -> ExchangeResponse:
    """OBO-exchange a validated canvas token for a downstream audience token.

    Validates the inbound canvas-backend-core token before exchanging — this
    prevents any unauthenticated caller from obtaining downstream tokens.

    Args:
        body.audience: Target service audience (must be in TOKEN_EXCHANGE_AUDIENCES).
        Authorization header: Bearer <canvas-backend-core token>.
    """
    auth_header = request.headers.get("Authorization", "")
    if not auth_header.startswith("Bearer "):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Authorization header with Bearer token required",
        )
    canvas_token = auth_header.removeprefix("Bearer ").strip()

    # Validate the canvas token before doing any exchange
    try:
        validate_token(canvas_token)
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail=str(exc),
        ) from exc

    if body.audience not in TOKEN_EXCHANGE_AUDIENCES:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Audience '{body.audience}' is not allowed. Allowed: {sorted(TOKEN_EXCHANGE_AUDIENCES)}",
        )

    try:
        ih_token = exchange_token(canvas_token, body.audience)
    except Exception as exc:
        logger.error("OBO exchange failed for audience %s: %s", body.audience, exc)
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail="Token exchange failed",
        ) from exc

    # Keycloak access tokens are typically 300s. Subtract 60s buffer.
    expires_at = int(time.time()) + 240

    return ExchangeResponse(access_token=ih_token, expires_at=expires_at)
