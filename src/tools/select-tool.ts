/**
 * Tool selection tool for presenting multiple tool options to the user.
 *
 * When the LLM identifies several tools that could handle a particular action,
 * it calls this tool to present the options as buttons. The user picks one,
 * and the result tells the LLM which tool to invoke next.
 *
 * @module tools/select-tool
 */

import { betaZodTool } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod";
import { UserDeclinedError } from "../util/errors";
import type { RequestElicitation } from "./types";
import { WILDCARD_STAGE, withMeta } from "./meta";

/**
 * Creates the select_tool tool backed by elicitation with button rendering.
 *
 * @param requestElicitation - Callback that shows an elicitation form with button-style options
 * @returns A betaZodTool instance for the chat runner
 */
export function createSelectToolTool(requestElicitation: RequestElicitation) {
  return withMeta(betaZodTool({
    name: "select_tool",
    description:
      "REQUIRED whenever you would ask the user whether to proceed with a tool action. " +
      "Instead of asking 'Would you like me to...?' or 'Should I...?' in plain text, call this tool to present the action and alternatives as clickable buttons. " +
      "Also use when 2+ tools could plausibly work, or when the user asks for options (e.g. 'what can I do next?'). " +
      "User picks one and you proceed with that tool immediately.",
    inputSchema: z.object({
      message: z
        .string()
        .describe("Explanation of what action needs to be performed"),
      options: z
        .array(
          z.object({
            label: z.string().describe("Human-readable button label"),
            description: z
              .string()
              .optional()
              .describe("Brief description of what this option does"),
            toolName: z.string().describe("Name of the tool to call"),
            toolInput: z
              .record(z.string(), z.unknown())
              .describe("Input arguments for the tool call"),
          }),
        )
        .min(2)
        .describe("Tool options for the user to choose from"),
    }),
    run: async (input) => {
      const result = await requestElicitation({
        message: input.message,
        requestedSchema: {
          type: "object",
          properties: {
            selection: {
              type: "string",
              oneOf: input.options.map((o, i) => ({
                const: String(i),
                title: o.label,
                ...(o.description ? { description: o.description } : {}),
              })),
            },
          },
          required: ["selection"],
        },
        variant: "buttons",
      });

      if (result.action !== "accept" || !result.content) {
        throw new UserDeclinedError("The user declined to select a tool option.");
      }

      const index = Number(result.content.selection);
      const selected = input.options[index];
      if (!selected) {
        throw new UserDeclinedError("The user declined to select a tool option.");
      }

      return [
        `User selected: ${selected.label}`,
        `Call tool: ${selected.toolName}`,
        `Input: ${JSON.stringify(selected.toolInput)}`,
        "",
        `Proceed by calling the "${selected.toolName}" tool with the input above.`,
      ].join("\n");
    },
  }), { stages: [WILDCARD_STAGE] });
}
