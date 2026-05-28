/**
 * Workspace file-reading and git-clone utilities for the `workspace_action` SSE event.
 *
 * Exports:
 *  - `readWorkspaceFiles(folderPath)` — recursively reads eligible source files
 *  - `cloneAndReadRepo(url, onUpdate)` — shallow-clones a repo then reads its files
 *
 * @module services/chat/workspace-file-reader
 */

import { execFile } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { promisify } from 'util';

const execFileAsync = promisify(execFile);

/**
 * Progress/status update callback passed to long-running operations
 * (git clone, workspace scan) so they can stream status messages back to
 * the caller without coupling to vscode or the webview directly.
 */
export type SendUpdate = (update: {
  /** 'thinking' = spinner/in-progress indicator; 'status' = completed step message */
  type: 'thinking' | 'status' | string;
  content: string;
  /** Optional structured payload for special event types. */
  data?: unknown;
}) => void;

// ---------------------------------------------------------------------------
// File inclusion / exclusion rules
// ---------------------------------------------------------------------------

/** Source-code file extensions the scanner will read. */
const INCLUDED_EXTENSIONS = new Set([
  '.cbl', '.cob', '.cobol',
  '.py', '.java',
  '.ts', '.tsx', '.js', '.jsx',
  '.go', '.rb', '.cs', '.cpp', '.c', '.h',
  '.sql', '.sh', '.yaml', '.yml', '.toml', '.xml', '.json',
]);

/** Specific filenames always included regardless of extension. */
const INCLUDED_FILENAMES = new Set([
  'package.json', 'pom.xml', 'requirements.txt',
  'Dockerfile', 'Makefile', 'build.gradle',
]);

/** Directory names never descended into. */
const EXCLUDED_DIRS = new Set([
  'node_modules', '.git', 'dist', 'build', '__pycache__',
  '.venv', '.env', 'vendor', 'target', 'out', '.next',
  'coverage', '.turbo', '.nx', 'bin', 'obj',
]);

/** Hard cap per file — larger files are skipped entirely. */
const MAX_FILE_BYTES = 500 * 1024; // 500 KB

/** Hard cap on total payload size — largest files are dropped first when exceeded. */
const MAX_TOTAL_BYTES = 5 * 1024 * 1024; // 5 MB

function shouldInclude(filePath: string): boolean {
  const basename = path.basename(filePath);
  if (INCLUDED_FILENAMES.has(basename)) return true;
  const ext = path.extname(filePath).toLowerCase();
  return INCLUDED_EXTENSIONS.has(ext);
}

// ---------------------------------------------------------------------------
// readWorkspaceFiles
// ---------------------------------------------------------------------------

/**
 * Recursively reads eligible source files from `folderPath`.
 *
 * Applies include/exclude rules, a per-file 500 KB cap, and a 5 MB total
 * cap (largest files are dropped first when the total is exceeded).
 *
 * @param folderPath - Absolute path of the directory to scan.
 * @returns Record mapping workspace-relative paths to UTF-8 file contents.
 */
export async function readWorkspaceFiles(folderPath: string): Promise<Record<string, string>> {
  const collected: Array<{ relPath: string; content: string; size: number }> = [];

  async function walk(dir: string): Promise<void> {
    let entries: import('fs').Dirent[];
    try {
      entries = await fs.promises.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!EXCLUDED_DIRS.has(entry.name)) {
          await walk(fullPath);
        }
      } else if (entry.isFile() && shouldInclude(fullPath)) {
        try {
          const stat = await fs.promises.stat(fullPath);
          if (stat.size > MAX_FILE_BYTES) continue; // skip oversized file
          const content = await fs.promises.readFile(fullPath, 'utf8');
          const relPath = path.relative(folderPath, fullPath);
          collected.push({ relPath, content, size: stat.size });
        } catch {
          // Skip unreadable files silently
        }
      }
    }
  }

  await walk(folderPath);

  // Apply total cap: sort by size descending and drop from the front until under limit.
  collected.sort((a, b) => b.size - a.size);
  let total = collected.reduce((sum, f) => sum + f.size, 0);
  let dropIdx = 0;
  while (total > MAX_TOTAL_BYTES && dropIdx < collected.length) {
    total -= collected[dropIdx]!.size;
    dropIdx++;
  }

  const result: Record<string, string> = {};
  for (const f of collected.slice(dropIdx)) {
    result[f.relPath] = f.content;
  }
  return result;
}

// ---------------------------------------------------------------------------
// cloneAndReadRepo
// ---------------------------------------------------------------------------

/**
 * Clones a git repository to a temporary directory, reads eligible source
 * files, and returns both the clone path and the file map.
 *
 * Uses `--depth 1` (shallow clone) to avoid downloading full history.
 *
 * @param url      - Git remote URL (HTTPS or SSH).
 * @param onUpdate - Progress callback for UI status messages.
 * @returns `{ clonedPath, files }` — the temporary clone directory and the
 *   source-file map ready to attach as `source_code` on a backend request.
 */
export async function cloneAndReadRepo(
  url: string,
  onUpdate: SendUpdate,
  /** If provided, clone into this directory instead of os.tmpdir()/construct-clone. */
  destDir?: string
): Promise<{ clonedPath: string; files: Record<string, string> }> {
  const repoName = url.split('/').pop()?.replace(/\.git$/, '') ?? 'repo';
  let cloneDest: string;
  if (destDir) {
    cloneDest = path.join(destDir, repoName);
  } else {
    const tempBase = path.join(os.tmpdir(), 'construct-clone');
    await fs.promises.mkdir(tempBase, { recursive: true });
    cloneDest = path.join(tempBase, `${repoName}-${Date.now()}`);
  }

  // If the destination already exists and is non-empty, reuse it (avoids
  // re-cloning when the same repo is requested more than once per session).
  let alreadyCloned = false;
  try {
    const existing = await fs.promises.readdir(cloneDest);
    if (existing.length > 0) {
      alreadyCloned = true;
      console.log(`[Construct] cloneAndReadRepo: reusing existing clone at ${cloneDest}`);
    }
  } catch {
    // Directory doesn't exist — proceed with clone.
  }

  onUpdate({ type: 'thinking', content: `Cloning ${repoName}…` });
  if (!alreadyCloned) {
    try {
      await execFileAsync('git', ['clone', '--depth', '1', url, cloneDest], { timeout: 120_000 });
    } catch (err) {
      throw new Error(`git clone failed for ${url}: ${String(err)}`);
    }
  }

  onUpdate({ type: 'thinking', content: 'Clone complete — reading source files…' });
  const files = await readWorkspaceFiles(cloneDest);
  onUpdate({
    type: 'status',
    content: `Repo ready ✓ (${Object.keys(files).length} files indexed)`,
  });

  return { clonedPath: cloneDest, files };
}
