/**
 * Repository interface for persisting project data.
 * Abstracts file system and git operations.
 * @module project/repository
 */

import type { ProjectConfig } from "./schema";
import type { TenantBinding } from "./tenant-binding";

export interface ProjectRepository {
  /**
   * Reads the project configuration from persistence.
   * @returns The project config, or undefined if not found/invalid.
   */
  readConfig(): Promise<ProjectConfig | undefined>;

  /**
   * Writes the project configuration to persistence.
   * @param config - The configuration to write.
   */
  writeConfig(config: ProjectConfig): Promise<void>;

  /**
   * Reads the tenant binding from `.rai/.tenant`.
   * @returns The raw parsed binding, or undefined if the file does not exist.
   */
  readTenantBinding(): Promise<TenantBinding | undefined>;

  /**
   * Writes a tenant binding to `.rai/.tenant`, creating `.rai/` if needed.
   * @param binding - A valid TenantBinding (checksum already set).
   */
  writeTenantBinding(binding: TenantBinding): Promise<void>;

  /**
   * Deletes the `.rai/.tenant` file if it exists.
   * Called by the Reset Client Binding command.
   */
  deleteTenantBinding(): Promise<void>;

  /**
   * Writes the welcome guide file.
   * @param content - The content of the welcome file.
   */
  writeWelcomeFile(content: string): Promise<void>;

  /**
   * Initializes a git repository in the project root.
   */
  initGitRepo(): Promise<void>;
}
