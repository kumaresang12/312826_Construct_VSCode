/**
 * VSCode implementation of the ProjectRepository.
 * Uses workspace.fs and child_process for file and git operations.
 * @module project/vscode-repository
 */

import * as vscode from "vscode";
import { writeTextDocumentAndSave } from "../util/write-text-document";
import { projectSchema, PROJECT_FILE, WELCOME_FILE, type ProjectConfig } from "./schema";
import { tenantBindingSchema, RAI_DIR, TENANT_BINDING_FILE, type TenantBinding } from "./tenant-binding";
import type { ProjectRepository } from "./repository";
import { initProjectGitRepo } from "./git-service";

/**
 * VSCode-backed implementation of {@link ProjectRepository}.
 *
 * Uses `workspace.fs` for file I/O and spawns `git` via `child_process`
 * for repository initialization.
 */
export class VsCodeProjectRepository implements ProjectRepository {
  /** @param folder - Workspace root URI containing the `.construct` file */
  constructor(private readonly folder: vscode.Uri) {}

  /**
   * Reads and validates the `.construct` project config.
   *
   * @returns Parsed config, or `undefined` if the file does not exist
   * @throws {SyntaxError} If the file contains invalid JSON
   * @throws {import("zod").ZodError} If the JSON does not match the project schema
   */
  async readConfig(): Promise<ProjectConfig | undefined> {
    const fileUri = vscode.Uri.joinPath(this.folder, PROJECT_FILE);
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
    return projectSchema.parse(json);
  }

  async writeConfig(config: ProjectConfig): Promise<void> {
    const fileUri = vscode.Uri.joinPath(this.folder, PROJECT_FILE);
    await writeTextDocumentAndSave(
      fileUri,
      JSON.stringify(config, null, 2),
    );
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
