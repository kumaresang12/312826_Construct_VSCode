/**
 * Chat webview utilities — truncation, tool summarizers, and guards.
 *
 * @module webview/chat/utils
 */

import type { ToolSummarizer } from "./types";

/** Default max length for truncating tool summaries and paths. */
export const TRUNCATE_DEFAULT_LEN = 50;

/** Max length for rename-style summaries (e.g. "oldPath → newPath"). */
export const TRUNCATE_RENAME_LEN = 60;

/** Max length for fallback single-value summary. */
export const TRUNCATE_FALLBACK_MAX = 60;

/** Truncates a string with ellipsis when over max length. */
export function truncate(
  s: string,
  max: number = TRUNCATE_DEFAULT_LEN,
): string {
  return s.length > max ? s.slice(0, max - 3) + "..." : s;
}

const pathSummary: ToolSummarizer = (input) => {
  const p = input.path ?? input.file_path;
  return typeof p === "string" ? truncate(p) : undefined;
};

export const TOOL_SUMMARIZERS: Record<string, ToolSummarizer> = {
  read_file: pathSummary,
  save_file: pathSummary,
  open_file: pathSummary,
  delete_file: pathSummary,
  rename_file: (input) => {
    const from = input.old_path ?? input.path;
    const to = input.new_path;
    if (typeof from === "string" && typeof to === "string")
      return truncate(`${from} → ${to}`, TRUNCATE_RENAME_LEN);
    return typeof from === "string" ? truncate(String(from)) : undefined;
  },
  create_directory: (input) =>
    typeof input.path === "string" ? truncate(input.path) : undefined,
  search_files: (input) =>
    typeof input.pattern === "string" ? truncate(input.pattern) : undefined,
  search_content: (input) =>
    typeof input.pattern === "string" ? truncate(input.pattern) : undefined,
  list_files: (input) =>
    typeof input.directory === "string" ? truncate(input.directory) : undefined,
  save_image: pathSummary,
  save_video: pathSummary,
};

function fallbackSummary(input: Record<string, unknown>): string | undefined {
  const shortKeys = [
    "path",
    "file_path",
    "name",
    "pattern",
    "query",
    "search",
    "url",
    "command",
    "directory",
    "filename",
  ];
  for (const key of shortKeys) {
    const val = input[key];
    if (typeof val === "string" && val.length > 0) return truncate(val);
  }
  for (const val of Object.values(input)) {
    if (
      typeof val === "string" &&
      val.length > 0 &&
      val.length <= TRUNCATE_FALLBACK_MAX
    )
      return truncate(val);
  }
  return undefined;
}

/** Summarizes tool input for display in the tool block header. */
export function summarizeToolInput(
  name: string,
  input?: Record<string, unknown>,
): string | undefined {
  if (!input || Object.keys(input).length === 0) return undefined;
  const summarizer = TOOL_SUMMARIZERS[name];
  return summarizer ? summarizer(input) : fallbackSummary(input);
}

/** Runtime guard for generic message payload validation. */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}
