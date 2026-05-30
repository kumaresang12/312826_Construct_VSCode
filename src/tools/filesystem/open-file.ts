/**
 * Open file tool for focusing the user on a workspace file in the editor.
 *
 * The LLM should call this after creating one or more files to direct
 * the user's attention to the most relevant artifact.
 *
 * @module tools/filesystem/open-file
 */

import { betaZodTool } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod";
import * as vscode from "vscode";
import { assertPathInWorkspace } from "./path-utils";
import { findFileType } from "./file-types";
import { wrapToolError } from "../errors";
import { WILDCARD_STAGE, withMeta } from "../meta";

/**
 * Creates the open_file tool scoped to the workspace.
 *
 * Opens a file in the VSCode editor so the user can review it. Intended
 * as a follow-up after file creation tools to direct attention.
 *
 * @param workspaceFolder - Workspace root URI; input path is relative to this
 * @returns A betaZodTool instance for the chat runner
 */
export function createOpenFileTool(workspaceFolder: vscode.Uri) {
  return withMeta(betaZodTool({
    name: "open_file",
    description:
      "Open a file in the editor to focus the user's attention. " +
      "Use this after creating files to direct the user to the most relevant one.",
    inputSchema: z.object({
      path: z
        .string()
        .describe("Relative path to the file to open in the editor"),
    }),
    run: async (input) => {
      assertPathInWorkspace(input.path);
      const uri = vscode.Uri.joinPath(workspaceFolder, input.path);
      const ft = findFileType(input.path);
      try {
        if (ft?.openCommand === "vscode.openWith" && ft.openArgs) {
          await vscode.commands.executeCommand(ft.openCommand, uri, ...ft.openArgs);
        } else if (ft?.openCommand) {
          await vscode.commands.executeCommand(ft.openCommand, uri);
        } else {
          const doc = await vscode.workspace.openTextDocument(uri);
          await vscode.window.showTextDocument(doc);
        }
        return `Opened ${input.path}`;
      } catch (err) {
        throw wrapToolError("open", input.path, err);
      }
    },
  }), { stages: [WILDCARD_STAGE] });
}
