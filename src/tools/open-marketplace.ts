/**
 * Open extension marketplace tool for directing users to browse installable extensions.
 *
 * The LLM calls this when no existing tool can fulfill the user's request,
 * suggesting the marketplace as a place to find and install relevant extensions.
 *
 * @module tools/open-marketplace
 */

import { betaZodTool } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod";
import * as vscode from "vscode";
import { WILDCARD_STAGE, withMeta } from "./meta";

/**
 * Creates the open_extension_marketplace tool.
 *
 * Opens the Extensions panel so the user can browse and install extensions
 * that may provide the capabilities the LLM lacks. No workspace or config required.
 *
 * @returns A betaZodTool instance for the chat runner
 */
export function createOpenMarketplaceTool() {
  return withMeta(betaZodTool({
    name: "open_extension_marketplace",
    description:
      "Open the extension marketplace so the user can browse and install extensions. " +
      "Use this when you cannot find an existing tool to fulfill the user's request.",
    inputSchema: z.object({
      reason: z
        .string()
        .describe(
          "Why you are suggesting the marketplace — what capability is missing",
        ),
    }),
    run: async (input) => {
      await vscode.commands.executeCommand("construct.extensions.open");
      return `Opened the extension marketplace. Reason: ${input.reason}`;
    },
  }), { stages: [WILDCARD_STAGE] });
}
