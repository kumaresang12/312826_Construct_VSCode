/**
 * Content search tool — grep-style search across workspace file contents.
 *
 * Unlike `search_files` (which fuzzy-matches file paths/names), this tool
 * searches inside file contents and returns matching lines with context.
 *
 * @module tools/filesystem/search-content
 */

import { betaZodTool } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod";
import * as vscode from "vscode";
import { assertPathInWorkspace, DEFAULT_EXCLUDE_PATTERN } from "./path-utils";
import { WILDCARD_STAGE, withMeta } from "../meta";

const MAX_MATCHES = 100;
const CONTEXT_LINES = 1;
const MAX_FILE_SIZE = 1024 * 1024; // 1 MB — skip large/binary files

/** A single content search match with surrounding context lines. */
interface Match {
  file: string;
  line: number;
  text: string;
  context: string[];
}

/** Heuristic: files containing null bytes are likely binary. @internal */
function isLikelyBinary(content: string): boolean {
  return content.includes("\0");
}

/**
 * Creates the search_content tool scoped to the workspace.
 *
 * Searches file contents for a text pattern (case-insensitive substring match)
 * and returns matching lines with surrounding context. Skips binary and
 * oversized files.
 *
 * @param workspaceFolder - Workspace root URI
 * @returns A betaZodTool instance for the chat runner
 */
export function createSearchContentTool(workspaceFolder: vscode.Uri) {
  return withMeta(betaZodTool({
    name: "search_content",
    description:
      "Search inside file contents for a text pattern (case-insensitive). " +
      "Returns matching lines with file paths and line numbers. " +
      "Use this to find specific code, text, or configuration values across the workspace. " +
      "Unlike search_files (which searches file names), this searches file contents.",
    inputSchema: z.object({
      pattern: z
        .string()
        .describe("Text pattern to search for (case-insensitive substring match)"),
      directory: z
        .string()
        .optional()
        .describe("Limit search to a specific directory (e.g. 'src/tools')"),
      limit: z
        .number()
        .int()
        .min(1)
        .max(MAX_MATCHES)
        .optional()
        .describe(`Max matches to return (default ${MAX_MATCHES})`),
    }),
    run: async (input) => {
      if (input.directory) {
        assertPathInWorkspace(input.directory);
      }

      const dir = input.directory?.replace(/\/+$/, "");
      const glob = dir ? `${dir}/**/*` : "**/*";
      const searchPattern = new vscode.RelativePattern(workspaceFolder, glob);
      const uris = await vscode.workspace.findFiles(searchPattern, DEFAULT_EXCLUDE_PATTERN);

      const normalizedQuery = input.pattern.toLowerCase();
      const maxResults = input.limit ?? MAX_MATCHES;
      const matches: Match[] = [];

      for (const uri of uris) {
        if (matches.length >= maxResults) {
          break;
        }

        try {
          const stat = await vscode.workspace.fs.stat(uri);
          if (stat.size > MAX_FILE_SIZE) {
            continue;
          }

          const data = await vscode.workspace.fs.readFile(uri);
          const content = Buffer.from(data).toString();

          if (isLikelyBinary(content)) {
            continue;
          }

          const lines = content.split("\n");
          const filePath = vscode.workspace.asRelativePath(uri, false);

          for (let i = 0; i < lines.length; i++) {
            if (matches.length >= maxResults) {
              break;
            }

            if (lines[i].toLowerCase().includes(normalizedQuery)) {
              const contextStart = Math.max(0, i - CONTEXT_LINES);
              const contextEnd = Math.min(lines.length - 1, i + CONTEXT_LINES);
              const context: string[] = [];
              for (let c = contextStart; c <= contextEnd; c++) {
                if (c !== i) {
                  context.push(`  ${c + 1}: ${lines[c]}`);
                }
              }

              matches.push({
                file: filePath,
                line: i + 1,
                text: lines[i],
                context,
              });
            }
          }
        } catch {
          continue;
        }
      }

      if (matches.length === 0) {
        const scope = dir ? ` in ${dir}` : "";
        return `No matches found for "${input.pattern}"${scope}`;
      }

      const grouped = new Map<string, Match[]>();
      for (const m of matches) {
        const list = grouped.get(m.file) ?? [];
        list.push(m);
        grouped.set(m.file, list);
      }

      const parts: string[] = [];
      for (const [file, fileMatches] of grouped) {
        const lines = fileMatches.map((m) => {
          const ctx = m.context.length > 0 ? `\n${m.context.join("\n")}` : "";
          return `  ${m.line}: ${m.text}${ctx}`;
        });
        parts.push(`${file}\n${lines.join("\n")}`);
      }

      const suffix =
        matches.length >= maxResults
          ? `\n\n(Results capped at ${maxResults} matches)`
          : "";
      return parts.join("\n\n") + suffix;
    },
  }), { stages: [WILDCARD_STAGE] });
}
