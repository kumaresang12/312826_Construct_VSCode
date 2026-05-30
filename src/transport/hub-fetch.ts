/**
 * Centralized Hub fetch wrapper.
 *
 * Injects auth headers into every request to the Integration Hub.
 *
 * In `keycloak` mode (default) it injects an `Authorization: Bearer <jwt>`
 * header using the stored Keycloak token, falling back to `x-api-key` when
 * no token is available yet.
 *
 * In `apiKey` mode it injects a static `x-api-key` header (local-dev fallback).
 *
 * Call {@link configureHubFetch} once at startup; all subsequent
 * {@link hubFetch} calls will use the configured auth strategy.
 *
 * @module transport/hub-fetch
 */

import type * as vscode from 'vscode';
import type { KeycloakAuthProvider } from '../auth/keycloakAuth';
import { getHubKey } from '../util/secrets';

/** Fixed tenant identifier required by the Integration Hub. */
const TENANT_ID = 'ihtenant1';

let storedAuthMode: 'apiKey' | 'keycloak' = 'apiKey';
let storedProvider: KeycloakAuthProvider | undefined;
/** SecretStorage used to retrieve the Hub API key in `apiKey` mode. Not used in production (keycloak mode). */
let storedSecrets: vscode.SecretStorage | undefined;

/**
 * Configures auth for all subsequent {@link hubFetch} calls.
 *
 * @param authMode    - 'keycloak' (default) or 'apiKey' (local-dev only, unused in production).
 * @param authProvider - KeycloakAuthProvider instance; required when using 'keycloak' mode.
 * @param secrets     - VSCode SecretStorage; required when using 'apiKey' mode.
 */
export function configureHubFetch(
  authMode: 'apiKey' | 'keycloak' = 'keycloak',
  authProvider?: KeycloakAuthProvider,
  secrets?: vscode.SecretStorage
): void {
  storedAuthMode = authMode;
  storedProvider = authProvider;
  storedSecrets = secrets;
}

/**
 * Drop-in replacement for `fetch()` that injects Hub auth headers.
 *
 * Caller-provided headers are preserved and merged (caller wins on conflict).
 */
export async function hubFetch(url: string, init?: RequestInit): Promise<Response> {
  const hubHeaders: Record<string, string> = {
    'tenant-id': TENANT_ID,
  };

  if (storedAuthMode === 'apiKey' && storedSecrets) {
    const apiKey = await getHubKey(storedSecrets);
    hubHeaders['x-api-key'] = apiKey;
  } else if (storedAuthMode === 'keycloak' && storedProvider) {
    // Always use the IH-scoped OBO token from the ASL — no fallback.
    // If the token is absent the user is not logged in; IH will return 401.
    const ihToken = await storedProvider.getExchangedToken('integration-hub-backend-core');
    if (ihToken) {
      hubHeaders['Authorization'] = `Bearer ${ihToken}`;
    }
    // Attach the scope JWT if one is cached (set after user picks a client).
    // IH verifies it locally — zero per-request ASL calls.
    const scopeToken = await storedProvider.getScopeToken();
    if (scopeToken) {
      hubHeaders['X-Scope-Token'] = `Bearer ${scopeToken}`;
    }
  }

  const merged: Record<string, string> = { ...hubHeaders };
  if (init?.headers) {
    const incoming = new Headers(init.headers);
    incoming.forEach((value, key) => {
      merged[key] = value;
    });
  }

  return fetch(url, { ...init, headers: merged });
}
