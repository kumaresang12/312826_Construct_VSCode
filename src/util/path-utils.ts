/**
 * Path validation and workspace directory utilities.
 *
 * Shared by tools and journey modules to avoid journey depending on tools.
 * @module util/path-utils
 */

import * as vscode from "vscode";
import { posix as pathPosix } from "node:path";

/**
 * Normalizes a path by converting backslashes to forward slashes.
 *
 * @param path - Raw path (may contain backslashes on Windows)
 * @returns Path with forward slashes only
 */
export function normalizePath(path: string): string {
  return path.replace(/\\/g, "/");
}

/**
 * Returns true if the path escapes the workspace (contains `..`).
 *
 * @param path - Relative path to check
 * @returns True if the path contains parent directory segments (`..`)
 */
export function pathEscapesWorkspace(path: string): boolean {
  const normalized = normalizePath(path);
  return normalized.startsWith("..") || normalized.includes("/..");
}

/**
 * Creates the parent directory for a relative file path when needed.
 *
 * No-op when the path is at workspace root (no parent directory).
 *
 * @param workspaceFolder - Workspace root URI
 * @param relativePath - Relative file path
 * @returns Resolves when the directory exists (or was already present)
 * @throws Rejects if workspace filesystem operations fail
 */
export async function ensureParentDirectory(
  workspaceFolder: vscode.Uri,
  relativePath: string,
): Promise<void> {
  const parentDir = pathPosix.dirname(relativePath);
  if (parentDir !== ".") {
    await vscode.workspace.fs.createDirectory(
      vscode.Uri.joinPath(workspaceFolder, parentDir),
    );
  }
}
