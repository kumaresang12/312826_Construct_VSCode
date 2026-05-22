/**
 * List files tool — lists all files in the workspace, optionally filtered by directory.
 *
 * Uses `workspace.findFiles` to enumerate workspace files, excluding common
 * non-source directories (node_modules, .git, dist, out).
 *
 * @module tools/filesystem/list-files
 */

import { betaZodTool } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod";
import * as vscode from "vscode";
import { assertPathInWorkspace, DEFAULT_EXCLUDE_PATTERN } from "./path-utils";
import { WILDCARD_STAGE, withMeta } from "../meta";

/**
 * Creates the list_files tool scoped to the workspace.
 *
 * Lists workspace files with optional directory filtering. Returns relative
 * paths sorted alphabetically.
 *
 * @param workspaceFolder - Workspace root URI
 * @returns A betaZodTool instance for the chat runner
 */
export function createListFilesTool(workspaceFolder: vscode.Uri) {
  return withMeta(betaZodTool({
    name: "list_files",
    description:
      "List all files in the workspace or within a specific directory. " +
      "Use this to understand the project structure before reading or searching files.",
    inputSchema: z.object({
      directory: z
        .string()
        .optional()
        .describe(
          "Relative directory path to list files from (e.g. 'src/tools'). " +
            "Omit to list all workspace files.",
        ),
    }),
    run: async (input) => {
      const dir = input.directory?.replace(/\/+$/, "");
      if (dir) {
        assertPathInWorkspace(dir);
      }

      const glob = dir ? `${dir}/**/*` : "**/*";
      const pattern = new vscode.RelativePattern(workspaceFolder, glob);
      const exclude = DEFAULT_EXCLUDE_PATTERN;
      const uris = await vscode.workspace.findFiles(pattern, exclude);

      if (uris.length === 0) {
        return dir
          ? `No files found in directory: ${dir}`
          : "No files found in the workspace.";
      }

      const paths = uris
        .map((uri) => vscode.workspace.asRelativePath(uri, false))
        .sort();

      return paths.join("\n");
    },
  }), { stages: [WILDCARD_STAGE] });
}
