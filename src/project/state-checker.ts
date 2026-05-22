/**
 * Project state checker — abstraction for querying project state.
 *
 * Decouples consumers from readProject and project structure; easier to mock in tests.
 *
 * @module project/state-checker
 */

import * as vscode from "vscode";
import { computeProjectHash } from "./hash";
import { readProject } from "./manager";
import type { ProjectRepository } from "./repository";

/**
 * Queries project-level state without exposing project internals.
 *
 * Consumers depend on this interface instead of `readProject` directly,
 * making it straightforward to provide test doubles.
 */
export interface ProjectStateChecker {
  /** Returns `true` when at least one `.journey` file exists in the workspace. */
  hasJourney(): Promise<boolean>;
  /** Returns `true` when at least one `.md` file exists under `plans/`. */
  hasPlan(): Promise<boolean>;
  /** Returns the deterministic project hash, or `undefined` when no project exists. */
  getProjectHash(): Promise<string | undefined>;
}

/**
 * Creates a project state checker for the given workspace folder.
 *
 * @param workspaceFolder - Workspace root URI (undefined if no folder open)
 * @param repo - Repository for reading/writing project config
 * @returns ProjectStateChecker instance
 */
export function createProjectStateChecker(
  workspaceFolder: vscode.Uri | undefined,
  repo: ProjectRepository,
): ProjectStateChecker {
  return {
    async hasJourney() {
      if (!workspaceFolder) {
        return false;
      }
      const files = await vscode.workspace.findFiles(
        new vscode.RelativePattern(workspaceFolder, '**/*.journey'),
        null,
        1,
      );
      return files.length > 0;
    },
    async hasPlan() {
      if (!workspaceFolder) {
        return false;
      }
      const files = await vscode.workspace.findFiles(
        new vscode.RelativePattern(workspaceFolder, 'plans/**/*.md'),
        null,
        1,
      );
      return files.length > 0;
    },
    async getProjectHash() {
      if (!workspaceFolder) {
        return undefined;
      }
      const project = await readProject(repo);
      if (!project) {
        return undefined;
      }
      return project.projectHash ?? computeProjectHash(project.name, project.createdAt);
    },
  };
}
