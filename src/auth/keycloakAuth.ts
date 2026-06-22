/**
 * ASL-backed authentication provider for the Construct VS Code extension.
 *
 * The extension owns the PKCE flow mechanics (code_verifier/code_challenge
 * generation, SecretStorage token cache) but delegates ALL Keycloak HTTP calls
 * to the ASL (Auxiliary Service Layer).  Keycloak URLs, realm names, client IDs
 * and client secrets never exist in the extension.
 *
 * Flow (Desktop VS Code)
 * ----------------------
 * 1. Extension generates code_verifier + code_challenge locally.
 * 2. Extension → GET  aslUrl/auth/authorize-url → receives base Keycloak auth URL.
 * 3. Extension appends PKCE params, opens system browser.
 * 4. User authenticates → browser → vscode://accenture.construct/auth/callback?code=XXX
 * 5. Extension → POST aslUrl/auth/token {code, code_verifier} → {access_token, …}
 * 6. Extension caches construct token in SecretStorage.
 * 7. For IH calls: POST aslUrl/token/exchange {audience} → IH-scoped token.
 *
 * Flow (code-server / hosted mode)
 * ---------------------------------
 * Same as above except steps 3-4 differ. Keycloak percent-encodes the `?` in
 * redirect URIs that already contain query parameters (e.g. `?vscode-reqid=1`
 * added by vscode.env.asExternalUri), causing code-server to return 404.
 * Instead we start a temporary loopback HTTP server and let code-server proxy
 * the Keycloak redirect to it via its `/proxy/{port}/` mechanism — giving a
 * clean redirect URI with no pre-existing query parameters.
 *
 * @module auth/keycloakAuth
 */

import * as crypto from 'crypto';
import * as http from 'http';
import * as net from 'net';
import * as vscode from 'vscode';

// ── Constants ─────────────────────────────────────────────────────────────────

/** Key used to persist the construct token set in VS Code SecretStorage. */
const TOKEN_SECRET_KEY = 'construct.keycloak.tokens';

/** Key used to persist per-audience exchanged tokens. */
const EXCHANGE_SECRET_KEY_PREFIX = 'construct.token.exchange.';

/** Key used to persist the ASL-signed scope JWT for the active client. */
const SCOPE_TOKEN_SECRET_KEY = 'construct.scope.token';

/** Proactively refresh the access token this many seconds before it expires. */
const EXPIRY_BUFFER_SECONDS = 60;

/** How long (ms) to wait for the browser login before giving up. */
const LOGIN_TIMEOUT_MS = 5 * 60 * 1000;

// ── Internal types ─────────────────────────────────────────────────────────────

interface StoredTokens {
  access_token: string;
  refresh_token?: string;
  /** Unix epoch (seconds) when the access token expires. */
  expires_at: number;
}

interface ExchangedToken {
  access_token: string;
  expires_at: number;
}

interface ScopeToken {
  token: string;
  /** Unix epoch seconds when the scope token expires. */
  expires_at: number;
}

interface PendingAuth {
  codeVerifier: string;
  redirectUri: string;
  resolve: () => void;
  reject: (err: Error) => void;
}

// ── Loopback server helpers ────────────────────────────────────────────────────

/**
 * Finds an available local TCP port in the given range.
 * Used to start a temporary OAuth callback server in code-server mode.
 */
async function _findAvailablePort(start = 10000, end = 10100): Promise<number> {
  for (let port = start; port <= end; port++) {
    const available = await new Promise<boolean>((resolve) => {
      const s = net.createServer();
      s.once('error', () => resolve(false));
      s.once('listening', () => s.close(() => resolve(true)));
      s.listen(port, '127.0.0.1');
    });
    if (available) { return port; }
  }
  throw new Error('No available local port found for OAuth callback server');
}

// ── KeycloakAuthProvider ───────────────────────────────────────────────────────

export class KeycloakAuthProvider {
  private readonly secrets: vscode.SecretStorage;

  /** Base URL of the ASL (e.g. http://localhost:8001). Set via setAslUrl(). */
  private _aslUrl = '';

  /**
   * In-flight login attempts keyed by the `state` parameter.
   * Entries are removed once resolved, rejected, or timed out.
   */
  private readonly _pending = new Map<string, PendingAuth>();

  /**
   * Deduplicates concurrent {@link login} calls — if a browser login is already
   * in progress, subsequent callers await the same promise instead of opening
   * a second browser tab.
   */
  private _loginPromise: Promise<void> | undefined;

  constructor(secrets: vscode.SecretStorage) {
    this.secrets = secrets;
  }

  /**
   * Must be called once the project config is loaded so the provider knows
   * where to reach the ASL.
   */
  setAslUrl(url: string): void {
    this._aslUrl = url.replace(/\/$/, '');
  }

  // ── Public API ────────────────────────────────────────────────────────────────

  /**
   * Returns a valid construct access token (JWT string), silently refreshing it
   * when it is within {@link EXPIRY_BUFFER_SECONDS} of expiry.
   *
   * Returns `undefined` when no session exists or the session cannot be refreshed.
   */
  async getValidToken(): Promise<string | undefined> {
    const stored = await this._loadTokens();
    if (!stored) {
      return undefined;
    }

    const nowSec = Math.floor(Date.now() / 1000);
    if (stored.expires_at - nowSec > EXPIRY_BUFFER_SECONDS) {
      return stored.access_token;
    }

    // Access token near/past expiry — try a silent refresh via ASL.
    if (stored.refresh_token) {
      try {
        const refreshed = await this._refreshViaAsl(stored.refresh_token);
        await this._storeTokens(refreshed);
        return refreshed.access_token;
      } catch {
        // Refresh token stale — clear everything; user must log in again.
        await this._clearTokens();
        return undefined;
      }
    }

    await this._clearTokens();
    return undefined;
  }

  /**
   * Returns an OBO-exchanged token for the given downstream audience, using
   * the ASL token exchange endpoint.  The result is cached in SecretStorage
   * and silently refreshed when close to expiry.
   *
   * @param audience - e.g. "integration-hub-backend-core"
   */
  async getExchangedToken(audience: string): Promise<string | undefined> {
    const constructToken = await this.getValidToken();
    if (!constructToken) {
      return undefined;
    }

    // Check cached exchange token
    const cacheKey = `${EXCHANGE_SECRET_KEY_PREFIX}${audience}`;
    const cached = await this._loadExchangedToken(cacheKey);
    const nowSec = Math.floor(Date.now() / 1000);
    if (cached && cached.expires_at - nowSec > EXPIRY_BUFFER_SECONDS) {
      return cached.access_token;
    }

    // Exchange via ASL
    if (!this._aslUrl) {
      return undefined;
    }
    try {
      const resp = await fetch(`${this._aslUrl}/token/exchange`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${constructToken}`,
        },
        body: JSON.stringify({ audience }),
      });
      if (!resp.ok) {
        const text = await resp.text().catch(() => resp.statusText);
        throw new Error(`ASL token exchange failed (${resp.status}): ${text}`);
      }
      const json = (await resp.json()) as Record<string, unknown>;
      const exchanged: ExchangedToken = {
        access_token: String(json['access_token'] ?? ''),
        expires_at: Math.floor(Date.now() / 1000) + Number(json['expires_in'] ?? 240),
      };
      await this.secrets.store(cacheKey, JSON.stringify(exchanged));
      return exchanged.access_token;
    } catch {
      return undefined;
    }
  }

  /**
   * Initiates the PKCE login flow via ASL.
   *
   * Opens the system browser at the Keycloak authorization endpoint obtained
   * from the ASL.  Resolves when authentication completes.  Concurrent callers
   * share a single browser tab.
   */
  async login(): Promise<void> {
    if (this._loginPromise) {
      return this._loginPromise;
    }
    this._loginPromise = this._doLogin().finally(() => {
      this._loginPromise = undefined;
    });
    return this._loginPromise;
  }

  private async _doLogin(): Promise<void> {
    if (!this._aslUrl) {
      throw new Error('ASL URL is not configured — open a Construct project first.');
    }

    const codeVerifier = this._generateVerifier();
    const codeChallenge = this._deriveChallenge(codeVerifier);
    const state = crypto.randomBytes(16).toString('hex');

    // Fetch the base authorization URL from the ASL
    const urlResp = await fetch(`${this._aslUrl}/auth/authorize-url`);
    if (!urlResp.ok) {
      const text = await urlResp.text().catch(() => urlResp.statusText);
      throw new Error(`Could not get authorization URL from ASL (${urlResp.status}): ${text}`);
    }
    const { auth_url: baseUrl } = (await urlResp.json()) as { auth_url: string };

    // Detect code-server: asExternalUri maps http://localhost:{port}/ to a proxy
    // URL (e.g. http://localhost:9080/proxy/{port}/). On desktop it returns the
    // URI unchanged. We use this to choose the right callback mechanism.
    const probePort = await _findAvailablePort();
    const probeLocal = vscode.Uri.parse(`http://localhost:${probePort}/auth/callback`);
    const probeExternal = await vscode.env.asExternalUri(probeLocal);
    const isCodeServer = probeExternal.toString(true) !== probeLocal.toString(true);

    let redirectUri: string;
    let authPromise: Promise<void>;

    if (isCodeServer) {
      // code-server: Keycloak percent-encodes '?' in redirect URIs that already
      // have query parameters (like ?vscode-reqid=1 from asExternalUri on a
      // vscode:// URI), causing code-server to return 404 on the callback.
      // Instead we start a loopback HTTP server and use code-server's
      // /proxy/{port}/ mechanism — the redirect URI has no pre-existing query
      // parameters so Keycloak appends ?code=...&state=... cleanly.
      redirectUri = probeExternal.toString(true);
      authPromise = this._serveLoopbackCallback(probePort, state, codeVerifier, redirectUri);
    } else {
      // Desktop VS Code: use the vscode:// URI handler (registered in extension.ts).
      const callbackUri = await vscode.env.asExternalUri(
        vscode.Uri.parse(`${vscode.env.uriScheme}://accenture.construct/auth/callback`)
      );
      redirectUri = callbackUri.toString(true);
      // PKCE requires the token-exchange redirect_uri to byte-for-byte match the
      // authorize redirect_uri, so store it on the pending entry for handleCallback.
      authPromise = new Promise<void>((resolve, reject) => {
        this._pending.set(state, { codeVerifier, redirectUri, resolve, reject });
      });
    }

    // Append PKCE and state parameters (extension owns these)
    const authUrl = new URL(baseUrl);
    authUrl.searchParams.set('response_type', 'code');
    authUrl.searchParams.set('redirect_uri', redirectUri);
    authUrl.searchParams.set('code_challenge', codeChallenge);
    authUrl.searchParams.set('code_challenge_method', 'S256');
    authUrl.searchParams.set('scope', 'openid profile email');
    authUrl.searchParams.set('state', state);
    authUrl.searchParams.set('prompt', 'login');

    const opened = await vscode.env.openExternal(vscode.Uri.parse(authUrl.toString()));
    if (!opened) {
      // User dismissed the "open external website" dialog — abort immediately.
      this._pending.delete(state);
      throw new Error('Login cancelled — please try again.');
    }

    const timeoutPromise = new Promise<never>((_, reject) =>
      setTimeout(() => {
        this._pending.delete(state);
        reject(new Error('Login timed out — please try again.'));
      }, LOGIN_TIMEOUT_MS)
    );

    await Promise.race([authPromise, timeoutPromise]);
  }

  /**
   * Starts a temporary local HTTP server to receive the OAuth authorization
   * code callback in code-server mode.
   *
   * Code-server proxies `http://localhost:9080/proxy/{port}/auth/callback`
   * to `http://localhost:{port}/auth/callback`, so Keycloak can redirect to
   * a clean URL without pre-existing query parameters.
   */
  private _serveLoopbackCallback(
    port: number,
    expectedState: string,
    codeVerifier: string,
    redirectUri: string,
  ): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const server = http.createServer((req, res) => {
        const url = new URL(req.url ?? '/', `http://localhost:${port}`);

        const code = url.searchParams.get('code');
        const state = url.searchParams.get('state');
        const error = url.searchParams.get('error');
        const errorDescription = url.searchParams.get('error_description');

        // Ignore requests that aren't OAuth callbacks (e.g. favicon).
        if (!code && !error) {
          res.writeHead(404);
          res.end();
          return;
        }

        // Respond immediately so the browser shows a friendly page.
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end(
          '<!DOCTYPE html><html><body style="font-family:sans-serif;text-align:center;padding:3rem">' +
          '<h2>Authentication complete</h2>' +
          '<p>You can close this tab and return to Construct.</p>' +
          '<script>window.close();</script>' +
          '</body></html>',
        );
        server.close();

        if (error || !code) {
          reject(new Error(errorDescription ?? error ?? 'No authorization code received'));
          return;
        }
        if (state !== expectedState) {
          reject(new Error('OAuth state mismatch — possible CSRF. Please try signing in again.'));
          return;
        }

        void this._exchangeCodeViaAsl(code, codeVerifier, redirectUri)
          .then((tokens) => this._storeTokens(tokens))
          .then(() => resolve())
          .catch((err: unknown) => reject(err instanceof Error ? err : new Error(String(err))));
      });

      // Listen on all interfaces so code-server's proxy can reach us regardless
      // of whether it connects via 127.0.0.1 (IPv4) or ::1 (IPv6 loopback).
      server.listen(port);
      server.on('error', (err) => reject(err));
    });
  }

  /**
   * Called by the VS Code URI handler when Keycloak redirects back to
   * `vscode://accenture.construct/auth/callback`.
   *
   * Extracts the authorization code and delegates the code exchange to the ASL.
   */
  handleCallback(uri: vscode.Uri): void {
    const params = new URLSearchParams(uri.query);
    const code = params.get('code');
    const state = params.get('state') ?? '';
    const error = params.get('error');
    const errorDescription = params.get('error_description');

    const pending = this._pending.get(state);
    if (!pending) {
      return;
    }
    this._pending.delete(state);

    if (error || !code) {
      pending.reject(
        new Error(errorDescription ?? error ?? 'No authorization code received in callback')
      );
      return;
    }

    void this._exchangeCodeViaAsl(code, pending.codeVerifier, pending.redirectUri)
      .then((tokens) => this._storeTokens(tokens))
      .then(() => pending.resolve())
      .catch((err: unknown) => pending.reject(err instanceof Error ? err : new Error(String(err))));
  }

  /**
   * Clears the stored construct session and any cached exchange tokens.
   */
  async signOut(): Promise<void> {
    await this._clearTokens();
    await this.secrets.delete(SCOPE_TOKEN_SECRET_KEY);
  }

  /**
   * Explicitly refreshes the stored session using the refresh token via the ASL.
   *
   * @returns `true` when the refresh succeeded; `false` otherwise.
   */
  async refreshSession(): Promise<boolean> {
    const stored = await this._loadTokens();
    if (!stored?.refresh_token) {
      return false;
    }
    try {
      const refreshed = await this._refreshViaAsl(stored.refresh_token);
      await this._storeTokens(refreshed);
      return true;
    } catch {
      await this._clearTokens();
      return false;
    }
  }

  // ── Scope token (client selection) ───────────────────────────────────────────

  /**
   * Calls POST aslUrl/tenancy/scope-token, caches the result in SecretStorage.
   * Must be called after the user selects a client.
   *
   * @param clientId - e.g. "GSK"
   */
  async fetchAndCacheScopeToken(clientId: string): Promise<void> {
    const constructToken = await this.getValidToken();
    if (!constructToken || !this._aslUrl) {
      return;
    }
    try {
      const resp = await fetch(`${this._aslUrl}/tenancy/scope-token`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${constructToken}`,
        },
        body: JSON.stringify({ client_id: clientId }),
      });
      if (!resp.ok) {
        const text = await resp.text().catch(() => resp.statusText);
        throw new Error(`ASL scope token request failed (${resp.status}): ${text}`);
      }
      const json = (await resp.json()) as Record<string, unknown>;
      const scopeToken: ScopeToken = {
        token: String(json['scope_token'] ?? ''),
        expires_at: Math.floor(Date.now() / 1000) + Number(json['expires_in'] ?? 28800),
      };
      if (scopeToken.token) {
        await this.secrets.store(SCOPE_TOKEN_SECRET_KEY, JSON.stringify(scopeToken));
      }
    } catch (err) {
      // Non-fatal — IH still functions without client scope, just without context filtering
      const msg = err instanceof Error ? err.message : String(err);
      void vscode.window.showWarningMessage(vscode.l10n.t('Construct: Could not fetch scope token — {0}', msg));
    }
  }

  /**
   * Reads the user's first name from the construct access token JWT claims.
   * Falls back to 'Consultant' if the token is absent or has no name claim.
   */
  async getFirstName(): Promise<string> {
    const token = await this.getValidToken();
    if (!token) {
      return 'Consultant';
    }
    try {
      const payload = JSON.parse(
        Buffer.from(token.split('.')[1]!, 'base64url').toString('utf-8')
      ) as Record<string, unknown>;
      const fullName =
        (payload['given_name'] as string | undefined) ??
        (payload['name'] as string | undefined) ??
        'Consultant';
      return fullName.split(' ')[0] ?? 'Consultant';
    } catch {
      return 'Consultant';
    }
  }

  /**
   * Returns the cached scope JWT if valid, or undefined if absent or expired.
   * Sent as X-Scope-Token on every IH request.
   */
  async getScopeToken(): Promise<string | undefined> {
    const raw = await this.secrets.get(SCOPE_TOKEN_SECRET_KEY);
    if (!raw) {
      return undefined;
    }
    try {
      const stored = JSON.parse(raw) as ScopeToken;
      const nowSec = Math.floor(Date.now() / 1000);
      if (stored.expires_at - nowSec > EXPIRY_BUFFER_SECONDS) {
        return stored.token;
      }
      // Expired — remove stale entry
      await this.secrets.delete(SCOPE_TOKEN_SECRET_KEY);
      return undefined;
    } catch {
      return undefined;
    }
  }

  // ── PKCE helpers ──────────────────────────────────────────────────────────────

  /** Generates a high-entropy, URL-safe code verifier (RFC 7636 §4.1). */
  private _generateVerifier(): string {
    return crypto.randomBytes(32).toString('base64url');
  }

  /** Derives the S256 code challenge from the verifier (RFC 7636 §4.2). */
  private _deriveChallenge(verifier: string): string {
    return crypto.createHash('sha256').update(verifier).digest('base64url');
  }

  // ── ASL HTTP helpers ─────────────────────────────────────────────────────────

  /** POST code + code_verifier to the ASL; returns construct tokens. */
  private async _exchangeCodeViaAsl(
    code: string,
    codeVerifier: string,
    redirectUri: string
  ): Promise<StoredTokens> {
    const resp = await fetch(`${this._aslUrl}/auth/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code, code_verifier: codeVerifier, redirect_uri: redirectUri }),
    });
    return this._parseTokenResponse(resp);
  }

  /** POST refresh_token to the ASL; returns new construct tokens. */
  private async _refreshViaAsl(refreshToken: string): Promise<StoredTokens> {
    const resp = await fetch(`${this._aslUrl}/auth/refresh`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refresh_token: refreshToken }),
    });
    return this._parseTokenResponse(resp);
  }

  private async _parseTokenResponse(resp: Response): Promise<StoredTokens> {
    if (!resp.ok) {
      const text = await resp.text().catch(() => resp.statusText);
      throw new Error(`ASL auth request failed (${resp.status}): ${text}`);
    }
    const json = (await resp.json()) as Record<string, unknown>;
    const access_token = String(json['access_token'] ?? '');
    const refresh_token = json['refresh_token'] ? String(json['refresh_token']) : undefined;
    // Use expires_in (relative seconds from Keycloak) and compute expires_at
    // against the *client* clock to avoid server↔client clock skew causing
    // premature token expiry or stale access tokens being served.
    const expires_in = Number(json['expires_in'] ?? 300);
    const expires_at = Math.floor(Date.now() / 1000) + expires_in;
    if (!access_token) {
      throw new Error('ASL auth response is missing access_token');
    }
    return { access_token, refresh_token, expires_at };
  }

  // ── SecretStorage helpers ─────────────────────────────────────────────────────

  private async _loadTokens(): Promise<StoredTokens | undefined> {
    const raw = await this.secrets.get(TOKEN_SECRET_KEY);
    if (!raw) {
      return undefined;
    }
    try {
      return JSON.parse(raw) as StoredTokens;
    } catch {
      return undefined;
    }
  }

  private async _loadExchangedToken(key: string): Promise<ExchangedToken | undefined> {
    const raw = await this.secrets.get(key);
    if (!raw) {
      return undefined;
    }
    try {
      return JSON.parse(raw) as ExchangedToken;
    } catch {
      return undefined;
    }
  }

  private async _storeTokens(tokens: StoredTokens): Promise<void> {
    await this.secrets.store(TOKEN_SECRET_KEY, JSON.stringify(tokens));
  }

  private async _clearTokens(): Promise<void> {
    await this.secrets.delete(TOKEN_SECRET_KEY);
  }
}

