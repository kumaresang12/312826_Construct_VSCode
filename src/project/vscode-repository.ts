/**
 * VSCode implementation of the ProjectRepository.
 * Uses workspace.fs and child_process for file and git operations.
 * @module project/vscode-repository
 */

import * as vscode from "vscode";
import { writeTextDocumentAndSave } from "../util/write-text-document";
import { projectSchema, WORKSPACE_PROJECT_CONFIG_KEY, WELCOME_FILE, type ProjectConfig } from "./schema";
import { tenantBindingSchema, RAI_DIR, TENANT_BINDING_FILE, type TenantBinding } from "./tenant-binding";
import type { ProjectRepository } from "./repository";
import { initProjectGitRepo } from "./git-service";

/**
 * VSCode-backed implementation of {@link ProjectRepository}.
 *
 * Uses `workspaceState` Memento for project config persistence, `workspace.fs`
 * for file I/O, and spawns `git` via `child_process` for repository initialization.
 */
export class VsCodeProjectRepository implements ProjectRepository {
  /**
   * @param folder - Workspace root URI
   * @param workspaceState - Per-workspace Memento for project config storage.
   *   Required for readConfig/writeConfig; optional when the repo is only used
   *   for file operations (e.g. writeWelcomeFile, initGitRepo during creation).
   */
  constructor(
    private readonly folder: vscode.Uri,
    private readonly workspaceState?: vscode.Memento
  ) {}

  /**
   * Reads and validates the project config from workspaceState Memento.
   *
   * @returns Parsed config, or `undefined` if not present or workspaceState unavailable
   * @throws {import("zod").ZodError} If the stored value does not match the project schema
   */
  async readConfig(): Promise<ProjectConfig | undefined> {
    if (!this.workspaceState) {
      return undefined;
    }
    const raw = this.workspaceState.get<unknown>(WORKSPACE_PROJECT_CONFIG_KEY);
    if (raw === undefined || raw === null) {
      return undefined;
    }
    return projectSchema.parse(raw);
  }

  async writeConfig(config: ProjectConfig): Promise<void> {
    if (!this.workspaceState) {
      throw new Error('VsCodeProjectRepository: workspaceState is required to write project config');
    }
    await this.workspaceState.update(WORKSPACE_PROJECT_CONFIG_KEY, config);
  }

  async readTenantBinding(): Promise<TenantBinding | undefined> {
    const fileUri = vscode.Uri.joinPath(this.folder, RAI_DIR, TENANT_BINDING_FILE);
    let data: Uint8Array;
    try {
      data = await vscode.workspace.fs.readFile(fileUri);
    } catch (err) {
      if (err instanceof vscode.FileSystemError && err.code === 'FileNotFound') {
        return undefined;
      }
      throw err;
    }
    const json = JSON.parse(Buffer.from(data).toString());
    return tenantBindingSchema.parse(json);
  }

  async writeTenantBinding(binding: TenantBinding): Promise<void> {
    // Ensure .rai/ directory exists before writing.
    const raiDir = vscode.Uri.joinPath(this.folder, RAI_DIR);
    try {
      await vscode.workspace.fs.stat(raiDir);
    } catch {
      await vscode.workspace.fs.createDirectory(raiDir);
    }
    const fileUri = vscode.Uri.joinPath(this.folder, RAI_DIR, TENANT_BINDING_FILE);
    await writeTextDocumentAndSave(fileUri, JSON.stringify(binding, null, 2));
  }

  async deleteTenantBinding(): Promise<void> {
    const fileUri = vscode.Uri.joinPath(this.folder, RAI_DIR, TENANT_BINDING_FILE);
    try {
      await vscode.workspace.fs.delete(fileUri);
    } catch (err) {
      // Ignore if already gone.
      if (!(err instanceof vscode.FileSystemError && err.code === 'FileNotFound')) {
        throw err;
      }
    }
  }

  async writeWelcomeFile(content: string): Promise<void> {
    const welcomeUri = vscode.Uri.joinPath(this.folder, WELCOME_FILE);
    await writeTextDocumentAndSave(welcomeUri, content);
  }

  async initGitRepo(): Promise<void> {
    await initProjectGitRepo(this.folder.fsPath);
  }
}
