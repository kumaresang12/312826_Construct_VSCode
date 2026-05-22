"""Tenancy service package — client registry, scope JWT signing, and JWKS."""

from .tenancy import (
    JWKS_DOCUMENT,
    SCOPE_TOKEN_TTL_SECONDS,
    get_client,
    get_clients_for_user,
    issue_scope_token,
)

__all__ = [
    "JWKS_DOCUMENT",
    "SCOPE_TOKEN_TTL_SECONDS",
    "get_client",
    "get_clients_for_user",
    "issue_scope_token",
]
