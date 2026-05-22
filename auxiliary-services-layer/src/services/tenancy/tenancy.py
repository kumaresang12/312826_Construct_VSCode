"""
Tenancy service — client registry, scope JWT signing, and JWKS.

This module owns:
  - The in-process RSA keypair used to sign scope tokens
  - The client registry (_ALL_CLIENTS)
  - Public functions to list clients and issue scope JWTs
  - The JWKS document IH uses to verify scope tokens locally

Swap _ALL_CLIENTS for a live DB lookup (keyed on `sub`) when per-user client
assignment becomes available. The function signatures remain unchanged.
"""

from __future__ import annotations

import base64
import logging
import math
import os
import time

import jwt
from cryptography.hazmat.primitives import serialization

logger = logging.getLogger(__name__)

# ── Scope JWT settings ─────────────────────────────────────────────────────────

# First-party assertion (ASL → IH). 8 h covers a full working day.
SCOPE_TOKEN_TTL_SECONDS = 8 * 3600

# ── RSA keypair — loaded from env vars (ASL_SIGNING_KEY_PEM + ASL_SIGNING_KEY_KID) ──


def _load_key_from_env() -> tuple:
    """Load the RSA private key and kid from environment variables.

    Both ASL_SIGNING_KEY_PEM and ASL_SIGNING_KEY_KID must be set.
    Raises RuntimeError on startup if either is missing or the PEM is invalid.
    """
    pem = os.environ.get("ASL_SIGNING_KEY_PEM", "").strip()
    kid = os.environ.get("ASL_SIGNING_KEY_KID", "").strip()
    if not pem or not kid:
        raise RuntimeError(
            "ASL_SIGNING_KEY_PEM and ASL_SIGNING_KEY_KID must be set in the environment. "
            "See .env.example for instructions."
        )
    # Allow \n literals (from .env files) as real newlines
    pem = pem.replace("\\n", "\n")
    try:
        private_key = serialization.load_pem_private_key(pem.encode(), password=None)
    except Exception as exc:
        raise RuntimeError(f"ASL_SIGNING_KEY_PEM is not a valid PEM private key: {exc}") from exc
    logger.info("[TENANCY] Loaded signing key from env (kid=%s)", kid)
    return private_key, private_key.public_key(), kid


_PRIVATE_KEY, _PUBLIC_KEY, _KID = _load_key_from_env()


def _encode_base64url_uint(n: int) -> str:
    length = math.ceil(n.bit_length() / 8)
    return base64.urlsafe_b64encode(n.to_bytes(length, "big")).rstrip(b"=").decode()


def _build_jwks() -> dict:
    pub_numbers = _PUBLIC_KEY.public_numbers()
    return {
        "keys": [
            {
                "kty": "RSA",
                "use": "sig",
                "alg": "RS256",
                "kid": _KID,
                "n": _encode_base64url_uint(pub_numbers.n),
                "e": _encode_base64url_uint(pub_numbers.e),
            }
        ]
    }


# Pre-built once — never changes within a process lifetime.
JWKS_DOCUMENT: dict = _build_jwks()

# ── Client registry ────────────────────────────────────────────────────────────

_BASE_SOURCES: list[str] = ["method1", "method1_ask", "client_collection"]

_ALL_CLIENTS: list[dict] = [
    {
        "client_id": "GSK",
        "client_name": "GlaxoSmithKline",
        "industry": "Pharma",
        "allowed_context_sources": _BASE_SOURCES,
    },
    {
        "client_id": "ACCENTURE_INTERNAL",
        "client_name": "Accenture Internal",
        "industry": "Consulting",
        "allowed_context_sources": _BASE_SOURCES + ["GenWizardProxy"],
    },
]


# ── Public API ─────────────────────────────────────────────────────────────────


def get_clients_for_user(_sub: str) -> list[dict]:
    """Return the full client list. Sub accepted for future per-user filtering."""
    return _ALL_CLIENTS


def get_client(client_id: str) -> dict | None:
    """Return the client record or None if not found (case-insensitive)."""
    for client in _ALL_CLIENTS:
        if client["client_id"].upper() == client_id.upper():
            return client
    return None


def issue_scope_token(user_id: str, client_id: str) -> tuple[str, int]:
    """Sign and return a scope JWT for the given user + client.

    Returns:
        (token_string, expires_at) — expires_at is Unix epoch seconds.

    Raises:
        ValueError: If client_id is not in the registry.
    """
    client = get_client(client_id)
    if client is None:
        raise ValueError(f"Client '{client_id}' not found in registry")

    now = int(time.time())
    expires_at = now + SCOPE_TOKEN_TTL_SECONDS

    payload = {
        "iss": "canvas-asl",
        "sub": user_id,
        "iat": now,
        "exp": expires_at,
        "client_id": client["client_id"],
        "client_name": client["client_name"],
        "allowed_context_sources": client["allowed_context_sources"],
    }

    token = jwt.encode(
        payload,
        _PRIVATE_KEY,
        algorithm="RS256",
        headers={"kid": _KID},
    )

    logger.info(
        "[TENANCY] Scope token issued — sub=%s client=%s sources=%s",
        user_id,
        client["client_id"],
        client["allowed_context_sources"],
    )

    return token, expires_at
