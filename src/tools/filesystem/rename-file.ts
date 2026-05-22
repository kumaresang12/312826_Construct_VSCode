/**
 * Rename/move file tool for relocating workspace files.
 *
 * Uses `workspace.fs.rename` with automatic parent directory creation
 * for the destination path.
 *
 * @module tools/filesystem/rename-file
 */

import { betaZodTool } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod";
import * as vscode from "vscode";
import { assertPathInWorkspace, ensureParentDirectory } from "./path-utils";
import { wrapToolError } from "../errors";
import { withMeta } from "../meta";

/**
 * Creates the rename_file tool scoped to the workspace.
 *
 * Renames or moves a file from one relative path to another. Creates
 * parent directories for the new path as needed. Fails if the source
 * does not exist or the target already exists.
 *
 * @param workspaceFolder - Workspace root URI; paths are relative to this
 * @returns A betaZodTool instance for the chat runner
 */
export function createRenameFileTool(workspaceFolder: vscode.Uri) {
  return withMeta(betaZodTool({
    name: "rename_file",
    description:
      "Rename or move a file within the workspace. " +
      "Creates parent directories for the new path as needed.",
    inputSchema: z.object({
      oldPath: z
        .string()
        .describe("Current relative path of the file"),
      newPath: z
        .string()
        .describe("New relative path for the file"),
    }),
    run: async (input) => {
      assertPathInWorkspace(input.oldPath);
      assertPathInWorkspace(input.newPath);

      const oldUri = vscode.Uri.joinPath(workspaceFolder, input.oldPath);
      const newUri = vscode.Uri.joinPath(workspaceFolder, input.newPath);

      try {
        await ensureParentDirectory(workspaceFolder, input.newPath);
        await vscode.workspace.fs.rename(oldUri, newUri, {
          overwrite: false,
        });
        return `Renamed ${input.oldPath} → ${input.newPath}`;
      } catch (err) {
        throw wrapToolError(
          "rename",
          `${input.oldPath} → ${input.newPath}`,
          err,
        );
      }
    },
  }), { stages: ["APPROVED"], categories: ["coder"] });
}
