/**
 * Delete file tool for removing workspace files.
 *
 * Gates deletion behind user approval. Rejects `.journey` files —
 * those should be deleted via the dedicated `delete_journey` tool.
 *
 * @module tools/filesystem/delete-file
 */

import { betaZodTool } from "@anthropic-ai/sdk/helpers/beta/zod";
import { ToolError } from "@anthropic-ai/sdk/lib/tools/ToolError";
import { z } from "zod";
import * as vscode from "vscode";
import { assertPathInWorkspace } from "./path-utils";
import { hasDedicatedDeleteTool } from "./file-types";
import { wrapToolError } from "../errors";
import type { RequestApproval } from "../types";
import { withMeta } from "../meta";

/**
 * Creates the delete_file tool scoped to the workspace.
 *
 * Deletes a file at the given relative path. Rejects `.journey` files
 * (use `delete_journey` instead). Gates behind `requestApproval` when provided.
 *
 * @param workspaceFolder - Workspace root URI; input path is relative to this
 * @param requestApproval - Optional callback to gate deletion behind user approval
 * @returns A betaZodTool instance for the chat runner
 */
export function createDeleteFileTool(
  workspaceFolder: vscode.Uri,
  requestApproval?: RequestApproval,
) {
  return withMeta(betaZodTool({
    name: "delete_file",
    description:
      "Delete a file from the workspace. Use this for removing files that are no longer needed. " +
      "Do NOT use this for .journey files — use delete_journey instead.",
    inputSchema: z.object({
      path: z
        .string()
        .describe("Relative path to the file to delete"),
    }),
    run: async (input) => {
      assertPathInWorkspace(input.path);

      const dedicatedTool = hasDedicatedDeleteTool(input.path);
      if (dedicatedTool) {
        throw new ToolError(
          `Use ${dedicatedTool} to delete this file type, not delete_file`,
        );
      }

      if (requestApproval) {
        await requestApproval(`Delete file "${input.path}"?`);
      }

      const uri = vscode.Uri.joinPath(workspaceFolder, input.path);
      try {
        await vscode.workspace.fs.delete(uri);
        return `Deleted ${input.path}`;
      } catch (err) {
        throw wrapToolError("delete", input.path, err);
      }
    },
  }), { stages: ["APPROVED"], categories: ["coder"] });
}
