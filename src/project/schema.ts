/**
 * Project config schema and types.
 * @module project/schema
 */

import { z } from 'zod';
import { mcpServerConfigSchema } from '../mcp/types';

/**
 * Zod schema for project metadata stored in VS Code's Memento (workspaceState).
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
 * Parsed and validated project configuration stored in Memento.
 *
 * Guaranteed to have valid `name`, `createdAt`, and `backendUrl`.
 * `id` and `mcpServers` are optional and validated when present.
 */
export type ProjectConfig = z.infer<typeof projectSchema>;

/** Memento key (workspaceState) for the active project configuration. */
export const WORKSPACE_PROJECT_CONFIG_KEY = 'construct.projectConfig';

/**
 * Memento key (globalState) for a project config that was just created and
 * is awaiting the new workspace to activate and claim it.
 */
export const PENDING_PROJECT_CONFIG_KEY = 'construct.pendingProjectConfig';

/** Shape of the globalState pending-config handoff record. */
export interface PendingProjectConfig {
  folderUri: string;
  config: ProjectConfig;
}

/** Filename for the welcome guide created alongside each new project. */
export const WELCOME_FILE = 'WELCOME.md';
