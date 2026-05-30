/**
 * Project config schema and types. Validates `.construct` file contents.
 * @module project/schema
 */

import { z } from 'zod';
import { mcpServerConfigSchema } from '../mcp/types';

/**
 * Zod schema for the `.construct` project metadata file.
 *
 * Validates optional `id`, project `name`, creation timestamp, `backendUrl`,
 * and optional `mcpServers`.
 * Used by `readProject` and `createProject`.
 */
export const projectSchema = z.object({
  id: z.string().optional(),
  name: z.string().min(1),
  createdAt: z.string().datetime({ offset: true }),
  backendUrl: z.string().url(),
  /** URL of the ASL (Auxiliary Service Layer) — owns Keycloak + Minio. */
  auxiliaryServiceUrl: z.string().url().optional(),
  projectHash: z.string().optional(),
  mcpServers: z.array(mcpServerConfigSchema).optional(),
});

/**
 * Parsed and validated project configuration from a `.construct` file.
 *
 * Guaranteed to have valid `name`, `createdAt`, and `backendUrl`.
 * `id` and `mcpServers` are optional and validated when present.
 */
export type ProjectConfig = z.infer<typeof projectSchema>;

/**
 * Filename for project metadata in the workspace root.
 * Each Construct project folder contains exactly one `.construct` file.
 */
export const PROJECT_FILE = '.construct';

/** Filename for the welcome guide created alongside each new project. */
export const WELCOME_FILE = 'WELCOME.md';
