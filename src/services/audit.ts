/**
 * AuditService — RIAI-7367 Agent Change Audit Trail.
 *
 * Records step-level mutation events to the ASL audit trail endpoint.
 * All writes are fire-and-forget: failures are logged but never propagate
 * to the caller so they never block user actions.
 *
 * @module services/audit
 */

import { aslFetch } from '../transport/asl-fetch';

// ── Types ─────────────────────────────────────────────────────────────────────

export interface AuditEventPayload {
  event_type: string;
  section: string;
  resource_type: string;
  resource_id: string;
  step_id?: string;
  journey_id?: string;
  tenant_id?: string;
  user_id?: string;
  username?: string;
  event_data?: Record<string, unknown>;
}

export interface HistoryFilters {
  journey_id?: string;
  sections?: string[];
  activity_type?: string;
  user_id?: string;
  start_date?: string;
  end_date?: string;
  q?: string;
  limit?: number;
  offset?: number;
  sort?: 'asc' | 'desc';
}

export interface AuditActor {
  user_id: string;
  username: string | null;
}

export interface AuditEventItem {
  event_id: string;
  summary: string;
  timestamp: string;
  activity_type: string;
  section: string;
  actor: AuditActor;
  event_data: Record<string, unknown>;
}

export interface AvailableFilters {
  sections: string[];
  users: AuditActor[];
  activity_types: string[];
}

export interface StepHistoryResponse {
  total: number;
  limit: number;
  offset: number;
  sort: string;
  events: AuditEventItem[];
  available_filters: AvailableFilters;
}

// ── Helpers ───────────────────────────────────────────────────────────────────

interface JwtLike {
  sub?: string;
  preferred_username?: string;
  name?: string;
  realm_id?: string;
  realm?: string;
  tid?: string;
}

function _parseJwtPayload(token: string): JwtLike | null {
  try {
    const parts = token.split('.');
    if (parts.length < 2) { return null; }
    const decoded = atob(parts[1].replace(/-/g, '+').replace(/_/g, '/'));
    return JSON.parse(decoded) as JwtLike;
  } catch {
    return null;
  }
}

// ── Module-level singleton ────────────────────────────────────────────────────

let _sharedInstance: AuditService | null = null;

/**
 * Store the shared AuditService instance (called once from extension.ts after
 * the project is loaded and Keycloak auth is ready).
 */
export function configureAuditService(service: AuditService): void {
  _sharedInstance = service;
}

/**
 * Retrieve the shared AuditService instance. Returns null if not yet configured
 * (e.g. before the project loads). All callers should treat null as a no-op.
 */
export function getAuditService(): AuditService | null {
  return _sharedInstance;
}

// ── Service ───────────────────────────────────────────────────────────────────

export class AuditService {
  private readonly aslUrl: string;
  private readonly _getToken: () => Promise<string | undefined>;

  constructor(aslUrl: string, getToken: () => Promise<string | undefined>) {
    this.aslUrl = aslUrl.replace(/\/$/, '');
    this._getToken = getToken;
  }

  /** Resolve user identity from the current access token. Falls back to safe defaults. */
  private async _identity(): Promise<{ user_id: string; username: string | undefined; tenant_id: string }> {
    try {
      const token = await this._getToken();
      if (!token) { return { user_id: 'unknown', username: undefined, tenant_id: 'unknown' }; }
      const claims = _parseJwtPayload(token);
      if (!claims) { return { user_id: 'unknown', username: undefined, tenant_id: 'unknown' }; }
      const user_id = claims.sub ?? 'unknown';
      const username = claims.preferred_username ?? claims.name;
      const tenant_id = claims.realm_id ?? claims.realm ?? claims.tid ?? 'unknown';
      return { user_id, username, tenant_id };
    } catch {
      return { user_id: 'unknown', username: undefined, tenant_id: 'unknown' };
    }
  }

  /**
   * Fire-and-forget: record an audit event. Never throws.
   */
  async record(event: AuditEventPayload): Promise<void> {
    try {
      const { user_id, username, tenant_id } = await this._identity();
      const body: AuditEventPayload = {
        event_data: {},
        ...event,
        user_id: event.user_id ?? user_id,
        username: event.username ?? username,
        tenant_id: event.tenant_id ?? tenant_id,
      };
      await aslFetch(`${this.aslUrl}/v1/audit/events`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
    } catch (err) {
      // Intentionally swallowed — audit must never block user actions.
      console.error('[AuditService] record failed:', err);
    }
  }

  /**
   * Fetch paginated history for a step.
   */
  async getStepHistory(stepId: string, filters: HistoryFilters = {}): Promise<StepHistoryResponse> {
    const params = new URLSearchParams();
    params.set('step_id', stepId);
    if (filters.journey_id)    { params.set('journey_id', filters.journey_id); }
    if (filters.sections?.length) {
      for (const s of filters.sections) {
        params.append('sections', s);
      }
    }
    if (filters.activity_type) { params.set('activity_type', filters.activity_type); }
    if (filters.user_id)       { params.set('user_id', filters.user_id); }
    if (filters.start_date)    { params.set('start_date', filters.start_date); }
    if (filters.end_date)      { params.set('end_date', filters.end_date); }
    if (filters.q)             { params.set('q', filters.q); }
    if (filters.limit !== undefined)  { params.set('limit', String(filters.limit)); }
    if (filters.offset !== undefined) { params.set('offset', String(filters.offset)); }
    if (filters.sort)          { params.set('sort', filters.sort); }

    const resp = await aslFetch(`${this.aslUrl}/v1/audit/events?${params.toString()}`);
    if (!resp.ok) {
      throw new Error(`AuditService: GET /v1/audit/events returned ${resp.status}`);
    }
    return resp.json() as Promise<StepHistoryResponse>;
  }
}
