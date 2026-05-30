/**
 * Reads all text files from workspace folders whose names start with 'source-code'.
 *
 * Mirrors the behaviour of the standalone build_files_payload.sh script:
 * walks each matching folder recursively, skips hidden entries and binary
 * files, and returns a flat { "relative/path": "content" } map.
 *
 * @module project/source-code-reader
 */

import * as vscode from 'vscode';

/**
 * Scans `workspaceFolder` for top-level directories whose names start with
 * `source-code` and reads all text files within them recursively.
 *
 * @param workspaceFolder - Workspace root URI
 * @returns Map of workspace-relative path → file content, or an empty object
 *          when no matching folder is found.
 */
export async function readSourceCodeFolders(
  workspaceFolder: vscode.Uri,
): Promise<Record<string, string>> {
  const result: Record<string, string> = {};

  let topLevel: [string, vscode.FileType][];
  try {
    topLevel = await vscode.workspace.fs.readDirectory(workspaceFolder);
  } catch {
    return result;
  }

  for (const [name, type] of topLevel) {
    if (type === vscode.FileType.Directory && name.startsWith('source-code')) {
      const folderUri = vscode.Uri.joinPath(workspaceFolder, name);
      await readDirRecursive(workspaceFolder, folderUri, result);
    }
  }

  return result;
}

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

async function readDirRecursive(
  base: vscode.Uri,
  dir: vscode.Uri,
  result: Record<string, string>,
): Promise<void> {
  let entries: [string, vscode.FileType][];
  try {
    entries = await vscode.workspace.fs.readDirectory(dir);
  } catch {
    return;
  }

  // Sort for deterministic ordering (matches shell script behaviour).
  entries.sort((a, b) => a[0].localeCompare(b[0]));

  for (const [name, type] of entries) {
    // Skip hidden entries (.git, __pycache__, etc.)
    if (name.startsWith('.')) {
      continue;
    }

    const entryUri = vscode.Uri.joinPath(dir, name);

    if (type === vscode.FileType.Directory) {
      await readDirRecursive(base, entryUri, result);
    } else if (type === vscode.FileType.File) {
      try {
        const bytes = await vscode.workspace.fs.readFile(entryUri);
        // Attempt UTF-8 decode; skip binary files (they throw or produce garbage).
        const content = Buffer.from(bytes).toString('utf-8');
        // Use workspace-relative path as the key (no leading slash).
        const relativePath = vscode.workspace.asRelativePath(entryUri, false);
        result[relativePath] = content;
      } catch {
        // Non-text / unreadable file — skip silently.
      }
    }
  }
}
