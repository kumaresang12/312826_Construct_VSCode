/**
 * Git service — initialises a project folder as a Git repository.
 *
 * Uses `child_process.execFile` (not `exec`) so arguments are passed directly
 * to the binary — no shell interpolation, no injection risk.
 *
 * Designed to fail gracefully: if Git is not installed, the folder is read-only,
 * or any git command fails, a console warning is emitted and the caller continues
 * normally. Project creation is never blocked by git failures.
 *
 * @module project/git-service
 */

import { execFile } from 'child_process';
import { promises as fs } from 'fs';
import * as path from 'path';
import { promisify } from 'util';

const execFileAsync = promisify(execFile);

/** Content written to `.gitignore` on every new project. */
const GITIGNORE_CONTENT = `# Environment variables — never commit secrets
.env
.env.*
!.env.example

# RAI session state — tenant binding and local agent state are machine-specific
.rai/
`;

/**
 * Runs a git command in the specified directory.
 *
 * @param cwd - Absolute path to run the command in
 * @param args - Git arguments (e.g. `['init']`, `['commit', '-m', 'msg']`)
 * @throws If the git process exits with a non-zero code
 */
async function runGit(cwd: string, args: string[]): Promise<void> {
  await execFileAsync('git', args, { cwd });
}

/**
 * Returns `true` when the given directory is already inside a Git repository.
 *
 * Uses `git rev-parse --git-dir` which exits 0 inside a repo and non-zero outside.
 */
async function isGitRepo(cwd: string): Promise<boolean> {
  try {
    await execFileAsync('git', ['rev-parse', '--git-dir'], { cwd });
    return true;
  } catch {
    return false;
  }
}

/**
 * Initialises the given folder as a Git repository and makes an initial commit.
 *
 * Steps performed:
 * 1. Skip `git init` if the folder is already a repository (reuse existing).
 * 2. Otherwise run `git init`.
 * 3. Write a `.gitignore` that excludes `.env` files.
 * 4. Stage all files with `git add .`.
 * 5. Commit with the message `"Initial project setup"`.
 *
 * If Git is not installed or any step fails, a warning is logged to the console
 * and the function returns without throwing — project creation continues normally.
 *
 * @param folderPath - Absolute path to the project folder
 */
export async function initProjectGitRepo(folderPath: string): Promise<void> {
  try {
    const alreadyRepo = await isGitRepo(folderPath);

    if (!alreadyRepo) {
      await runGit(folderPath, ['init']);
    }

    // Write .gitignore before staging so it is included in the first commit
    const gitignorePath = path.join(folderPath, '.gitignore');
    await fs.writeFile(gitignorePath, GITIGNORE_CONTENT, { encoding: 'utf-8', flag: 'wx' }).catch(
      // 'wx' flag means "fail if file exists" — if the user already has one, leave it alone
      () => undefined
    );

    await runGit(folderPath, ['add', '.']);
    await runGit(folderPath, ['commit', '-m', 'Initial project setup']);
  } catch (err) {
    console.warn(
      '[construct] Git initialisation skipped:',
      err instanceof Error ? err.message : String(err)
    );
  }
}
