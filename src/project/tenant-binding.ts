/**
 * Tenant binding — persists and verifies the client engagement chosen at
 * project formation.
 *
 * Stored at `.rai/.tenant` (gitignored), separate from the project config in
 * `.construct` so the immutable project identity is never mixed with mutable
 * identity state.
 *
 * The checksum is SHA-256 over the four binding fields, including `projectHash`
 * from `.construct`, so a valid `.rai/.tenant` cannot be transplanted between
 * projects.
 *
 * @module project/tenant-binding
 */

import { createHash } from 'crypto';
import { z } from 'zod';

// ── Constants ──────────────────────────────────────────────────────────────────

/** Directory under the workspace root that holds all RAI session state. */
export const RAI_DIR = '.rai';

/** Filename for the tenant binding inside `.rai/`. */
export const TENANT_BINDING_FILE = '.tenant';

/** Relative path from workspace root. */
export const TENANT_BINDING_PATH = `${RAI_DIR}/${TENANT_BINDING_FILE}`;

// ── Schema ─────────────────────────────────────────────────────────────────────

export const tenantBindingSchema = z.object({
  /** Client identifier as issued by ASL, e.g. "GSK". */
  clientId: z.string().min(1),
  /** Human-readable client name, e.g. "GlaxoSmithKline". */
  clientName: z.string().min(1),
  /** ISO-8601 timestamp of when the binding was created. */
  setAt: z.string().datetime({ offset: true }),
  /**
   * SHA-256 hex digest of `clientId + ":" + clientName + ":" + setAt + ":" + projectHash`.
   * Verified on every read to detect accidental or deliberate tampering.
   */
  checksum: z.string().length(64),
});

export type TenantBinding = z.infer<typeof tenantBindingSchema>;

// ── Checksum ───────────────────────────────────────────────────────────────────

/**
 * Computes the expected SHA-256 checksum for a tenant binding.
 *
 * Inputs are joined with ":" so fields cannot bleed into one another.
 *
 * @param clientId - Client identifier
 * @param clientName - Human-readable client name
 * @param setAt - ISO-8601 binding timestamp
 * @param projectHash - Immutable project hash from `.construct` (binds this record to one project)
 */
export function computeTenantChecksum(
  clientId: string,
  clientName: string,
  setAt: string,
  projectHash: string
): string {
  return createHash('sha256')
    .update(`${clientId}:${clientName}:${setAt}:${projectHash}`)
    .digest('hex');
}

// ── Verification result ────────────────────────────────────────────────────────

export type TenantBindingResult =
  | { status: 'valid'; binding: TenantBinding }
  | { status: 'missing' }
  | { status: 'tampered' };

/**
 * Verifies a raw binding object against its embedded checksum.
 *
 * @param raw - Parsed (but not yet trusted) binding
 * @param projectHash - Immutable project hash from `.construct`
 * @returns `valid` if the checksum matches; `tampered` otherwise
 */
export function verifyTenantBinding(
  raw: TenantBinding,
  projectHash: string
): TenantBindingResult {
  const expected = computeTenantChecksum(
    raw.clientId,
    raw.clientName,
    raw.setAt,
    projectHash
  );
  if (expected !== raw.checksum) {
    return { status: 'tampered' };
  }
  return { status: 'valid', binding: raw };
}

/**
 * Builds a new, valid TenantBinding ready to be written to disk.
 *
 * @param clientId - Client identifier
 * @param clientName - Human-readable client name
 * @param projectHash - Immutable project hash from `.construct`
 */
export function createTenantBinding(
  clientId: string,
  clientName: string,
  projectHash: string
): TenantBinding {
  const setAt = new Date().toISOString();
  const checksum = computeTenantChecksum(clientId, clientName, setAt, projectHash);
  return { clientId, clientName, setAt, checksum };
}
