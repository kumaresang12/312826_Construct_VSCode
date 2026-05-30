/**
 * Save file tool for writing content to workspace files.
 *
 * Persists via `writeTextDocumentAndSave` so open buffers stay in sync.
 * Parent directories must already exist — use journey tools for nested paths.
 *
 * @module tools/filesystem/save-file
 */

import { betaZodTool } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod";
import * as vscode from "vscode";
import { assertPathInWorkspace } from "./path-utils";
import { writeTextDocumentAndSave } from "./write-text-document";
import { wrapToolError } from "../errors";
import { withMeta } from "../meta";

/**
 * Creates the save_file tool scoped to the workspace.
 *
 * Writes content to a file at the given relative path. Overwrites existing
 * files. Throws ToolError if the path is invalid or write fails.
 *
 * @param workspaceFolder - Workspace root URI; input path is relative to this
 * @returns A betaZodTool instance for the chat runner
 */
export function createSaveFileTool(workspaceFolder: vscode.Uri) {
  return withMeta(betaZodTool({
    name: "save_file",
    description:
      "Save content to a file in the workspace. " +
      "After saving files, use open_file to focus the user on the most relevant one.",
    inputSchema: z.object({
      path: z.string().describe("Relative path within the workspace"),
      content: z.string().describe("File content to write"),
    }),
    run: async (input) => {
      assertPathInWorkspace(input.path);

      // For .journey files, enforce unique node IDs before writing.
      if (input.path.endsWith('.journey')) {
        try {
          const parsed = JSON.parse(input.content) as Record<string, unknown>;
          if (Array.isArray(parsed.nodes)) {
            const seen = new Set<string>();
            const dupes: string[] = [];
            for (const n of parsed.nodes as Array<{ id?: string }>) {
              if (n.id && seen.has(n.id)) dupes.push(n.id);
              else if (n.id) seen.add(n.id);
            }
            if (dupes.length > 0) {
              const list = [...new Set(dupes)].map((id) => `"${id}"`).join(', ');
              throw new Error(
                `Duplicate node IDs detected in .journey file: [${list}]. ` +
                'Every node MUST have a globally unique ID. ' +
                'Rename each duplicate using the convention sp-<phaseNumber>-<slug> for subphases ' +
                '(e.g. "sp-2-governance" and "sp-3-governance") and update all edges that reference them, then retry save_file.'
              );
            }
          }
        } catch (err) {
          if ((err as Error).message.includes('Duplicate node IDs')) throw err;
          // JSON parse failure — let the write proceed and let the schema validator catch it.
        }
      }

      const uri = vscode.Uri.joinPath(workspaceFolder, input.path);
      try {
        await writeTextDocumentAndSave(uri, input.content);
        return `Saved ${input.path}`;
      } catch (err) {
        throw wrapToolError("save", input.path, err);
      }
    },
  }), { stages: ["APPROVED"], categories: ["coder", "debugger"] });
}
