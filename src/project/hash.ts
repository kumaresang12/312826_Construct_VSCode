/**
 * Deterministic project hash for identifying projects in enterprise memory.
 *
 * Uses immutable project fields (name + createdAt) so the hash never changes
 * after creation.
 *
 * @module project/hash
 */

import { createHash } from 'crypto';

/**
 * Computes a deterministic SHA-256 hex hash from the project name and
 * creation timestamp.
 *
 * @param name - Project name (from `.construct` config)
 * @param createdAt - ISO-8601 creation timestamp (from `.construct` config)
 * @returns 64-character lowercase hex string
 */
export function computeProjectHash(name: string, createdAt: string): string {
  return createHash('sha256').update(`${name}:${createdAt}`).digest('hex');
}
