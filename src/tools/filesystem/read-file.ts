/**
 * Read file tool for reading workspace file content.
 *
 * Uses `workspace.fs.readFile` for direct file access. Paths are resolved
 * relative to the workspace root.
 *
 * @module tools/filesystem/read-file
 */

import { betaZodTool } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod";
import * as vscode from "vscode";
import { assertPathInWorkspace } from "./path-utils";
import { wrapToolError } from "../errors";
import { WILDCARD_STAGE, withMeta } from "../meta";

/**
 * Creates the read_file tool scoped to the workspace.
 *
 * Reads file content as UTF-8 text. Throws ToolError if the file does
 * not exist or is unreadable.
 *
 * @param workspaceFolder - Workspace root URI; input path is relative to this
 * @returns A betaZodTool instance for the chat runner
 */
export function createReadFileTool(workspaceFolder: vscode.Uri) {
  return withMeta(betaZodTool({
    name: "read_file",
    description: "Read the content of a file in the workspace",
    inputSchema: z.object({
      path: z.string().describe("Relative path within the workspace"),
    }),
    run: async (input) => {
      assertPathInWorkspace(input.path);
      const uri = vscode.Uri.joinPath(workspaceFolder, input.path);
      try {
        const data = await vscode.workspace.fs.readFile(uri);
        return Buffer.from(data).toString();
      } catch (err) {
        throw wrapToolError("read", input.path, err);
      }
    },
  }), { stages: [WILDCARD_STAGE] });
}
