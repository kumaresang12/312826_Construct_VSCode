"""
Keycloak utilities for the Canvas Extension ASL.

Token flow
----------
The VS Code extension uses PKCE (client: canvas-web-core) to obtain JWTs whose
audience is ``canvas-backend-core`` (KEYCLOAK_TOKEN_AUDIENCE).

ASL validates those tokens, then uses its own ``canvas-backend-core`` service
credentials to OBO-exchange them for downstream audiences:
  - ``integration-hub-backend-core``  — for IH chat/model calls
  - ``tools-backend-core``            — for MCP tools / PPT generation

Environment variables
---------------------
KEYCLOAK_URL             Base URL of the Keycloak server.
KEYCLOAK_REALM           Realm name.
KEYCLOAK_TOKEN_AUDIENCE  Audience expected in incoming extension tokens.
                         Default: canvas-backend-core
KEYCLOAK_CLIENT_ID       ASL service client ID (for OBO exchange only).
                         Default: canvas-backend-core
KEYCLOAK_CLIENT_SECRET   ASL service client secret (required for exchange).
KEYCLOAK_ENABLED         Set to "false" to disable auth (local dev only).
KEYCLOAK_VERIFY_SSL      Set to "false" to disable SSL verification (dev only).
TOKEN_EXCHANGE_AUDIENCES Comma-separated audiences allowed for exchange.
                         Default: integration-hub-backend-core,tools-backend-core
"""

import logging
import os
from functools import lru_cache
from typing import cast

import requests
import jwt
from cryptography.hazmat.primitives.asymmetric.rsa import RSAPublicKey
from jwt.algorithms import RSAAlgorithm

logger = logging.getLogger(__name__)

# ── Configuration ──────────────────────────────────────────────────────────────

KEYCLOAK_ENABLED: bool = os.getenv("KEYCLOAK_ENABLED", "true").lower() != "false"

KEYCLOAK_URL: str = os.getenv(
    "KEYCLOAK_URL",
    "https://devops11.riai-le.accenture.com/keycloak",
)
REALM: str = os.getenv("KEYCLOAK_REALM", "riai-sec")

# Audience expected in tokens sent by the extension
TOKEN_AUDIENCE: str = os.getenv("KEYCLOAK_TOKEN_AUDIENCE", "canvas-backend-core")

# Public PKCE client — used in the browser authorization URL (no secret)
PKCE_CLIENT_ID: str = os.getenv("KEYCLOAK_PKCE_CLIENT_ID", "canvas-web-core")

# ASL service client — used ONLY for outbound OBO token exchange
CLIENT_ID: str = os.getenv("KEYCLOAK_CLIENT_ID", "canvas-backend-core")
CLIENT_SECRET: str = os.getenv("KEYCLOAK_CLIENT_SECRET", "")

# Downstream service audiences the ASL is allowed to exchange tokens for
TOKEN_EXCHANGE_AUDIENCES: set[str] = {
    a.strip()
    for a in os.getenv(
        "TOKEN_EXCHANGE_AUDIENCES",
        "integration-hub-backend-core,tools-backend-core",
    ).split(",")
    if a.strip()
}

ISSUER: str = f"{KEYCLOAK_URL}/realms/{REALM}"
JWKS_URL: str = f"{ISSUER}/protocol/openid-connect/certs"
TOKEN_ENDPOINT: str = f"{ISSUER}/protocol/openid-connect/token"
ALGORITHMS: list[str] = ["RS256"]

# Accept issuer with or without trailing slash
_VALID_ISSUERS: tuple[str, str] = (ISSUER.rstrip("/"), ISSUER.rstrip("/") + "/")


# ── FUNCTION 1: Token Validation ───────────────────────────────────────────────


@lru_cache(maxsize=1)
def _get_jwks() -> dict:
    """Fetch and cache the JWKS from Keycloak."""
    verify_ssl = os.getenv("KEYCLOAK_VERIFY_SSL", "true").lower() != "false"
    try:
        response = requests.get(JWKS_URL, timeout=10, verify=verify_ssl)
        response.raise_for_status()
        jwks_data = response.json()

        if not jwks_data.get("keys"):
            raise requests.RequestException("Invalid JWKS response: missing keys")

        logger.info("Fetched JWKS from Keycloak: %d key(s)", len(jwks_data["keys"]))
        return jwks_data

    except requests.exceptions.Timeout:
        logger.error("Timeout fetching JWKS from %s", JWKS_URL)
        raise requests.RequestException("JWKS fetch timeout") from None

    except requests.exceptions.ConnectionError:
        logger.error("Connection error fetching JWKS from %s", JWKS_URL)
        raise requests.RequestException("Cannot connect to Keycloak") from None

    except requests.exceptions.HTTPError as exc:
        logger.error("HTTP error fetching JWKS: %s", exc.response.status_code)
        raise requests.RequestException("Keycloak service unavailable") from exc

    except Exception as exc:
        logger.error("Unexpected error fetching JWKS: %s", exc)
        raise requests.RequestException("JWKS fetch failed") from exc


def _get_signing_key(token: str) -> RSAPublicKey:
    """Return the RSA public key whose kid matches the token header."""
    try:
        headers = jwt.get_unverified_header(token)
    except jwt.exceptions.DecodeError as exc:
        raise ValueError(f"Invalid token header: {exc!s}") from exc

    kid = headers.get("kid")
    if not kid:
        raise ValueError("Token header missing 'kid'")

    jwks = _get_jwks()
    for key in jwks.get("keys", []):
        if key.get("kid") == kid:
            return cast(RSAPublicKey, RSAAlgorithm.from_jwk(key))

    raise ValueError(f"No JWKS key found for kid '{kid}'")


def validate_token(access_token: str) -> dict:
    """Validate a Keycloak JWT issued by the Canvas PKCE flow.

    Verifies RS256 signature, audience (canvas-backend-core), expiry, and issuer.

    Returns:
        Decoded JWT payload on success.

    Raises:
        ValueError: Human-readable message on any validation failure.
    """
    if not access_token or not access_token.strip():
        raise ValueError("Access token is required")

    if access_token.strip().count(".") != 2:
        raise ValueError("Invalid token format: expected three dot-separated segments")

    try:
        unverified = jwt.decode(
            access_token, algorithms=ALGORITHMS, options={"verify_signature": False}
        )
    except jwt.exceptions.DecodeError as exc:
        raise ValueError("Malformed token") from exc

    # Audience check — Keycloak may put audience in aud or azp
    raw_aud = unverified.get("aud")
    raw_azp = (unverified.get("azp") or "").strip()
    aud_list = [raw_aud] if isinstance(raw_aud, str) else list(raw_aud or [])
    if TOKEN_AUDIENCE not in aud_list and raw_azp != TOKEN_AUDIENCE:
        logger.warning(
            "Audience mismatch — expected '%s', aud=%s azp=%s",
            TOKEN_AUDIENCE,
            raw_aud,
            raw_azp or None,
        )
        raise ValueError(
            f"Invalid audience: expected '{TOKEN_AUDIENCE}', got aud={raw_aud!r} azp={raw_azp!r}"
        )

    try:
        signing_key = _get_signing_key(access_token)
    except requests.RequestException as exc:
        raise ValueError("Authentication service unavailable") from exc

    try:
        payload = jwt.decode(
            access_token,
            signing_key,
            algorithms=ALGORITHMS,
            audience=TOKEN_AUDIENCE,
            leeway=600,  # 10-minute clock-skew leeway
            options={"verify_iss": False},
        )
    except jwt.ExpiredSignatureError:
        raise ValueError("Access token has expired") from None
    except jwt.exceptions.InvalidAudienceError:
        # azp-only tokens: audience claim may differ; re-decode without aud check
        payload = jwt.decode(
            access_token,
            signing_key,
            algorithms=ALGORITHMS,
            leeway=600,
            options={"verify_iss": False, "verify_aud": False},
        )
    except jwt.exceptions.InvalidTokenError as exc:
        raise ValueError(f"Invalid access token: {exc!s}") from exc

    token_iss = (payload.get("iss") or "").rstrip("/")
    if token_iss not in _VALID_ISSUERS:
        raise ValueError(f"Issuer not allowed: {payload.get('iss')!r}")

    logger.info(
        "Token validated — sub: %s, azp: %s", payload.get("sub"), payload.get("azp")
    )
    return payload


# ── FUNCTION 2: Token Exchange (OBO) ──────────────────────────────────────────


def exchange_token(subject_token: str, audience: str) -> tuple[str, int]:
    """Exchange a received access token for one scoped to a target downstream service.

    The ASL uses its own canvas-backend-core client credentials to perform
    Keycloak token exchange (RFC 8693) so IH/tools receive a correctly-scoped token
    while the original user identity (sub) is preserved.

    When KEYCLOAK_ENABLED=false (local dev), the subject token is passed through
    unchanged so downstream services in dev mode accept it without validation.

    Args:
        subject_token: JWT received from the extension (canvas-backend-core audience).
        audience:      Target service client ID (e.g. 'integration-hub-backend-core').

    Returns:
        New access token string scoped for audience.

    Raises:
        ValueError: If audience not in allowed list or CLIENT_SECRET missing.
        requests.RequestException: On network/Keycloak errors.
    """
    if not KEYCLOAK_ENABLED:
        logger.warning(
            "[AUTH] KEYCLOAK_ENABLED=false — skipping OBO exchange, passing token through. "
            "DO NOT use in production."
        )
        return subject_token, 300  # IH in dev mode accepts any/no token

    if not CLIENT_SECRET:
        raise ValueError(
            "KEYCLOAK_CLIENT_SECRET is not set — required for OBO token exchange."
        )

    if audience not in TOKEN_EXCHANGE_AUDIENCES:
        raise ValueError(
            f"Audience '{audience}' is not in TOKEN_EXCHANGE_AUDIENCES. "
            f"Allowed: {sorted(TOKEN_EXCHANGE_AUDIENCES)}"
        )

    logger.info(
        "OBO token exchange — client: %s → audience: %s", CLIENT_ID, audience
    )

    data = {
        "grant_type": "urn:ietf:params:oauth:grant-type:token-exchange",
        "client_id": CLIENT_ID,
        "client_secret": CLIENT_SECRET,
        "subject_token": subject_token,
        "subject_token_type": "urn:ietf:params:oauth:token-type:access_token",
        "requested_token_type": "urn:ietf:params:oauth:token-type:access_token",
        "audience": audience,
    }

    verify_ssl = os.getenv("KEYCLOAK_VERIFY_SSL", "true").lower() != "false"
    try:
        response = requests.post(
            TOKEN_ENDPOINT,
            headers={"Content-Type": "application/x-www-form-urlencoded"},
            data=data,
            timeout=15,
            verify=verify_ssl,
        )
        response.raise_for_status()

        response_json = response.json()
        new_token = response_json.get("access_token", "")
        if not new_token:
            raise requests.RequestException("Token exchange response missing access_token")
        expires_in = int(response_json.get("expires_in", 300))

        logger.info("OBO exchange successful — audience: %s", audience)
        return new_token, expires_in

    except requests.exceptions.Timeout:
        logger.error("Timeout during token exchange for audience '%s'", audience)
        raise requests.RequestException("Token exchange timeout") from None

    except requests.exceptions.ConnectionError:
        logger.error("Connection error during token exchange for audience '%s'", audience)
        raise requests.RequestException("Cannot connect to Keycloak for token exchange") from None

    except requests.exceptions.HTTPError as exc:
        try:
            body: object = exc.response.json()
        except Exception:
            body = exc.response.text if exc.response is not None else str(exc)
        logger.error(
            "HTTP error during token exchange — status: %s, body: %s",
            exc.response.status_code if exc.response else "unknown",
            body,
        )
        raise

    except Exception as exc:
        logger.error("Unexpected error during token exchange: %s", exc)
        raise
