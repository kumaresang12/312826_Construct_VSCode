/**
 * Shared factory for binary file tools (image, video).
 *
 * Both save_image and save_video decode base64 input and write to workspace
 * files. This factory eliminates duplication between the two.
 *
 * @module tools/save-binary
 */

import { betaZodTool } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod";
import * as vscode from "vscode";
import { assertPathInWorkspace, ensureParentDirectory } from "./filesystem/path-utils";
import { wrapToolError } from "./errors";

/** Configuration for a binary file save tool (image, video, etc.). */
interface SaveBinaryToolConfig {
  /** Tool name registered with the LLM (e.g. `save_image`). */
  name: string;
  /** Human-readable media label used in descriptions and messages. */
  mediaType: string;
  /** Comma-separated allowed file extensions (e.g. `.png, .jpg`). */
  extensions: string;
}

/**
 * Creates a tool that decodes base64 data and writes it to a workspace file.
 *
 * @param workspaceFolder - Workspace root URI; input path is relative to this
 * @param config - Tool name, media type label, and allowed file extensions
 * @returns A betaZodTool instance for the chat runner
 */
export function createSaveBinaryTool(
  workspaceFolder: vscode.Uri,
  config: SaveBinaryToolConfig,
) {
  return betaZodTool({
    name: config.name,
    description:
      `Save ${config.mediaType === "image" ? "an image" : `a ${config.mediaType}`} to a file in the workspace. Accepts base64-encoded ${config.mediaType} data ` +
      "and writes the decoded binary content to the specified path.",
    inputSchema: z.object({
      path: z
        .string()
        .describe(
          `Relative path for the ${config.mediaType} file. ` +
            `Should use an appropriate extension: ${config.extensions}`,
        ),
      data: z.string().describe(`Base64-encoded ${config.mediaType} data`),
    }),
    run: async (input) => {
      assertPathInWorkspace(input.path);
      const uri = vscode.Uri.joinPath(workspaceFolder, input.path);
      try {
        await ensureParentDirectory(workspaceFolder, input.path);
        const binary = Buffer.from(input.data, "base64");
        await vscode.workspace.fs.writeFile(uri, binary);
        return `Saved ${config.mediaType} at ${input.path}`;
      } catch (err) {
        throw wrapToolError(`save ${config.mediaType} at`, input.path, err);
      }
    },
  });
}
