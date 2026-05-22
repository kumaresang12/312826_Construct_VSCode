/**
 * Tool error helpers — ToolError creation and re-throw logic for tool handlers.
 *
 * Separated from `util/errors` to keep the shared utility layer free of
 * Anthropic SDK dependencies.
 *
 * @module tools/errors
 */

import { ToolError } from "@anthropic-ai/sdk/lib/tools/ToolError";
import { toErrorMessage } from "../util/errors";

/**
 * Handles tool errors: re-throws ToolError as-is, otherwise wraps with wrapToolError.
 * Use in catch blocks where the inner code may throw ToolError directly.
 *
 * @param err - Caught error
 * @param action - Verb describing the operation (e.g. "read", "save", "delete")
 * @param pathOrContext - Path or context string; pass empty string when no path applies
 * @throws {ToolError} Always — either rethrows the original or wraps the error
 */
export function handleToolError(
  err: unknown,
  action: string,
  pathOrContext: string,
): never {
  if (err instanceof ToolError) {
    throw err;
  }
  throw wrapToolError(action, pathOrContext, err);
}

/**
 * Creates a ToolError for tool handlers with a standardized message format.
 *
 * @param action - Verb describing the operation (e.g. "read", "save", "delete")
 * @param pathOrContext - Path or context string (e.g. input.path, "oldPath -> newPath").
 *   Pass empty string when no path applies (e.g. journey parse errors).
 * @param err - Caught error
 * @returns ToolError suitable for throwing from tool run handlers
 */
export function wrapToolError(
  action: string,
  pathOrContext: string,
  err: unknown,
): ToolError {
  const msg = pathOrContext
    ? `Failed to ${action} ${pathOrContext}: ${toErrorMessage(err)}`
    : `Failed to ${action}: ${toErrorMessage(err)}`;
  return new ToolError(msg);
}
