/**
 * Create directory tool for making directories in the workspace.
 *
 * Uses `workspace.fs.createDirectory` which creates intermediate
 * directories as needed (like `mkdir -p`).
 *
 * @module tools/filesystem/create-directory
 */

import { betaZodTool } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod";
import * as vscode from "vscode";
import { assertPathInWorkspace } from "./path-utils";
import { wrapToolError } from "../errors";
import { withMeta } from "../meta";

/**
 * Creates the create_directory tool scoped to the workspace.
 *
 * Creates a directory at the given relative path, including any
 * intermediate directories. No-ops if the directory already exists.
 *
 * @param workspaceFolder - Workspace root URI; input path is relative to this
 * @returns A betaZodTool instance for the chat runner
 */
export function createDirectoryTool(workspaceFolder: vscode.Uri) {
  return withMeta(betaZodTool({
    name: "create_directory",
    description:
      "Create a directory in the workspace. Creates intermediate directories as needed. " +
      "No-ops if the directory already exists.",
    inputSchema: z.object({
      path: z
        .string()
        .describe("Relative path for the directory to create"),
    }),
    run: async (input) => {
      assertPathInWorkspace(input.path);
      const uri = vscode.Uri.joinPath(workspaceFolder, input.path);
      try {
        await vscode.workspace.fs.createDirectory(uri);
        return `Created directory ${input.path}`;
      } catch (err) {
        throw wrapToolError("create directory", input.path, err);
      }
    },
  }), { stages: ["APPROVED"], categories: ["coder"] });
}
