/**
 * Search files tool — fuzzy file search in the workspace using Fuse.js.
 *
 * Tokenizes file paths by splitting on separators and camelCase boundaries,
 * enabling natural-language queries like "journey collect to cash" to match
 * `order_to_cash_improvement.journey`.
 *
 * @module tools/filesystem/search-files
 */

import { betaZodTool } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod";
import * as vscode from "vscode";
import { WILDCARD_STAGE, withMeta } from "../meta";
import { DEFAULT_EXCLUDE_PATTERN } from "./path-utils";

/** A workspace file entry with pre-computed search tokens for Fuse.js. */
interface FileEntry {
  path: string;
  name: string;
  nameTokens: string;
}

/**
 * Converts a file path into lowercase space-separated tokens for fuzzy matching.
 *
 * Strips extensions, splits on separators (`-`, `_`, `.`, `/`, `\`), and breaks
 * camelCase boundaries so "orderToCash" becomes "order to cash".
 *
 * @param filename - File path or name to tokenize
 * @returns Lowercase space-separated tokens
 */
function tokenize(filename: string): string {
  return filename
    .replace(/\.[^.]+$/, "")
    .replace(/[-_./\\]/g, " ")
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .toLowerCase();
}

/**
 * Lists all workspace files with pre-computed search tokens.
 *
 * Excludes `node_modules`, `.git`, `dist`, and `out` directories.
 *
 * @param workspaceFolder - Workspace root URI
 * @returns File entries with path, name, and tokenized name for Fuse.js
 */
async function listWorkspaceFiles(
  workspaceFolder: vscode.Uri,
): Promise<FileEntry[]> {
  const pattern = new vscode.RelativePattern(workspaceFolder, "**/*");
  const exclude = DEFAULT_EXCLUDE_PATTERN;
  const uris = await vscode.workspace.findFiles(pattern, exclude);
  return uris.map((uri) => {
    const rel = vscode.workspace.asRelativePath(uri, false);
    const name = rel.split("/").pop() ?? rel;
    return { path: rel, name, nameTokens: tokenize(rel) };
  });
}

/**
 * Creates the search_files tool for fuzzy workspace file search.
 *
 * Uses Fuse.js with tokenized paths. Understands partial names, word fragments,
 * and natural-language queries (e.g. "journey collect to cash").
 *
 * @param workspaceFolder - Workspace root URI
 * @returns A betaZodTool instance for the chat runner
 */
export function createSearchFilesTool(workspaceFolder: vscode.Uri) {
  return withMeta(betaZodTool({
    name: "search_files",
    description:
      "Fuzzy-search for files in the workspace by name or keywords. " +
      "Understands partial names, word fragments, and natural-language queries " +
      '(e.g. "journey collect to cash" finds order_to_cash_improvement.journey).',
    inputSchema: z.object({
      query: z.string().describe("Search query — file name, keywords, or description"),
      limit: z
        .number()
        .int()
        .min(1)
        .max(50)
        .optional()
        .describe("Max results to return (default 10)"),
    }),
    run: async (input) => {
      const { default: Fuse } = await import("fuse.js");
      const files = await listWorkspaceFiles(workspaceFolder);
      const fuse = new Fuse(files, {
        keys: [
          { name: "nameTokens", weight: 0.6 },
          { name: "path", weight: 0.3 },
          { name: "name", weight: 0.1 },
        ],
        threshold: 0.5,
        includeScore: true,
        ignoreLocation: true,
        useExtendedSearch: false,
      });

      const queryTokens = tokenize(input.query);
      const results = fuse.search(queryTokens, {
        limit: input.limit ?? 10,
      });

      if (results.length === 0) {
        return "No files found matching the query.";
      }

      return results
        .map((r, i) => `${i + 1}. ${r.item.path}`)
        .join("\n");
    },
  }), { stages: [WILDCARD_STAGE] });
}
