/**
 * Save image tool — decodes base64 image data and writes to workspace.
 *
 * @module tools/save-image
 */

import * as vscode from "vscode";
import { createSaveBinaryTool } from "./save-binary";
import { withMeta } from "./meta";

/**
 * Creates the save_image tool scoped to the workspace.
 *
 * @param workspaceFolder - Workspace root URI; input path is relative to this
 * @returns A betaZodTool instance for the chat runner
 */
export function createSaveImageTool(workspaceFolder: vscode.Uri) {
  return withMeta(
    createSaveBinaryTool(workspaceFolder, {
      name: "save_image",
      mediaType: "image",
      extensions: ".png, .jpg, .jpeg, .gif, .svg, .webp",
    }),
    { stages: ["APPROVED"], categories: ["coder"] },
  );
}
