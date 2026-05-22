/**
 * Save video tool — decodes base64 video data and writes to workspace.
 *
 * @module tools/save-video
 */

import * as vscode from "vscode";
import { createSaveBinaryTool } from "./save-binary";
import { withMeta } from "./meta";

/**
 * Creates the save_video tool scoped to the workspace.
 *
 * @param workspaceFolder - Workspace root URI; input path is relative to this
 * @returns A betaZodTool instance for the chat runner
 */
export function createSaveVideoTool(workspaceFolder: vscode.Uri) {
  return withMeta(
    createSaveBinaryTool(workspaceFolder, {
      name: "save_video",
      mediaType: "video",
      extensions: ".mp4, .webm, .mov",
    }),
    { stages: ["APPROVED"], categories: ["coder"] },
  );
}
