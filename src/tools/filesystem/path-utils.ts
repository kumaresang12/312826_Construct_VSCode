/**
 * Path validation utilities for workspace-scoped tools.
 *
 * Pure path logic and ensureParentDirectory live in util/path-utils;
 * this module adds ToolError-based assertPathInWorkspace.
 *
 * @module tools/filesystem/path-utils
 */

import { ToolError } from "@anthropic-ai/sdk/lib/tools/ToolError";
import { pathEscapesWorkspace } from "../../util/path-utils";

/** Error message when a path escapes the workspace. */
const PATH_ESCAPES_MESSAGE = "Path must not escape workspace";

/** Glob pattern excluding generated/dependency directories from workspace file listings. */
export const DEFAULT_EXCLUDE_PATTERN = "**/{node_modules,.git,dist,out}/**";

export {
  normalizePath,
  pathEscapesWorkspace,
  ensureParentDirectory,
} from "../../util/path-utils";

/**
 * Asserts that a path does not escape the workspace.
 *
 * @param path - Relative path provided by tool input
 * @throws {ToolError} If the path escapes the workspace
 */
export function assertPathInWorkspace(path: string): void {
  if (pathEscapesWorkspace(path)) {
    throw new ToolError(`${PATH_ESCAPES_MESSAGE}: ${path}`);
  }
}
