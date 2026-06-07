/**
 * Project lifecycle — create and read `.construct` project metadata files.
 *
 * Each Construct project is a folder containing a `.construct` JSON file with
 * the project name, creation timestamp, backend URL, optional project ID,
 * and optional MCP server configurations.
 *
 * On creation the folder is also initialised as a Git repository so that
 * journeys, artifacts, and conversations are version-controlled from day one.
 *
 * @module project/manager
 */

import type { ProjectConfig } from './schema';
import type { ProjectRepository } from './repository';
import { computeProjectHash } from './hash';
import {
  createTenantBinding,
  verifyTenantBinding,
  type TenantBindingResult,
} from './tenant-binding';

/**
 * Creates a new project by writing a `WELCOME.md` guide and initialising git
 * in the given folder. The project config is returned for the caller to persist
 * via VS Code's Memento API (workspaceState) once the new workspace activates.
 *
 * @param repo - Project repository
 * @param name - Human-readable project name (non-empty)
 * @param backendUrl - Anthropic-compatible backend URL (valid URL format)
 * @param welcomeContent - Content of the WELCOME.md file
 * @returns The project configuration — caller must persist it via Memento
 * @throws Error if the folder is not writable or file write fails
 */
export async function createProject(
  repo: ProjectRepository,
  name: string,
  backendUrl: string,
  welcomeContent: string,
  auxiliaryServiceUrl?: string
): Promise<ProjectConfig> {
  const createdAt = new Date().toISOString();
  const config: ProjectConfig = {
    name,
    createdAt,
    backendUrl,
    ...(auxiliaryServiceUrl ? { auxiliaryServiceUrl } : {}),
    projectHash: computeProjectHash(name, createdAt),
  };

  await repo.writeWelcomeFile(welcomeContent);
  await repo.initGitRepo();

  return config;
}

/**
 * Reads and validates the `.construct` project config from a workspace folder.
 *
 * Returns `undefined` if the file is missing, unreadable, or fails zod validation.
 * Does not throw — invalid JSON or schema errors are swallowed.
 *
 * @param repo - Project repository
 * @returns The parsed project config, or `undefined` if the file is missing or invalid
 */
export async function readProject(repo: ProjectRepository): Promise<ProjectConfig | undefined> {
  return repo.readConfig();
}

/**
 * Reads and verifies the tenant binding from `.rai/.tenant`.
 *
 * Requires the project's `projectHash` to validate the checksum, ensuring the
 * binding was created for this specific project.
 *
 * @param repo - Project repository
 * @param projectHash - Immutable hash from the `.construct` project config
 * @returns `{status:'valid', binding}`, `{status:'missing'}`, or `{status:'tampered'}`
 */
export async function readAndVerifyTenantBinding(
  repo: ProjectRepository,
  projectHash: string
): Promise<TenantBindingResult> {
  let raw;
  try {
    raw = await repo.readTenantBinding();
  } catch {
    // Parse/schema error — treat as tampered.
    return { status: 'tampered' };
  }
  if (!raw) {
    return { status: 'missing' };
  }
  return verifyTenantBinding(raw, projectHash);
}

/**
 * Creates and persists a new tenant binding to `.rai/.tenant`.
 *
 * Overwrites any existing binding (used after picker selection or after reset).
 *
 * @param repo - Project repository
 * @param clientId - Client identifier, e.g. "GSK"
 * @param clientName - Human-readable client name, e.g. "GlaxoSmithKline"
 * @param projectHash - Immutable hash from the `.construct` project config
 */
export async function writeTenantBinding(
  repo: ProjectRepository,
  clientId: string,
  clientName: string,
  projectHash: string
): Promise<void> {
  const binding = createTenantBinding(clientId, clientName, projectHash);
  await repo.writeTenantBinding(binding);
}

/**
 * Deletes the `.rai/.tenant` file, forcing the picker to reappear on next sign-in.
 *
 * Called by the "Construct: Reset Client Binding" command.
 *
 * @param repo - Project repository
 */
export async function resetTenantBinding(repo: ProjectRepository): Promise<void> {
  await repo.deleteTenantBinding();
}

