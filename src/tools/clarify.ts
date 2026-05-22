/**
 * Clarify tool for requesting structured user input via elicitation.
 *
 * Presents a multi-select form with titled options and an optional free-text
 * field. Uses the elicitation protocol so the UI renders as an interactive
 * form in the chat webview.
 *
 * @module tools/clarify
 */

import { betaZodTool } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod";
import { UserDeclinedError } from "../util/errors";
import type { RequestElicitation } from "./types";
import { WILDCARD_STAGE, withMeta } from "./meta";

/**
 * Creates the clarify tool backed by elicitation.
 *
 * The LLM calls this tool when it needs the user to choose among options
 * or provide additional context before proceeding.
 *
 * @param requestElicitation - Callback that displays an elicitation form in the chat UI
 *   and resolves with the user's selections and optional free-text input
 * @returns A betaZodTool instance for the chat runner
 */
export function createClarifyTool(requestElicitation: RequestElicitation) {
  return withMeta(betaZodTool({
    name: "clarify",
    description:
      "Ask the user to select from a set of options and optionally provide free-text input. " +
      "Use this when you are uncertain about the user's intent or need to disambiguate between multiple valid approaches.",
    inputSchema: z.object({
      question: z.string().describe("The question to present to the user"),
      options: z
        .array(
          z.object({
            value: z.string().describe("Machine-readable identifier"),
            label: z
              .string()
              .describe("Human-readable label shown to the user"),
          }),
        )
        .min(2)
        .describe("Options for the user to choose from (multi-select)"),
      freeTextLabel: z
        .string()
        .optional()
        .describe(
          "Label for an optional free-text input field. Omit to skip free text.",
        ),
    }),
    run: async (input) => {
      const properties: Record<string, Record<string, unknown>> = {
        selections: {
          type: "array",
          title: "Select all that apply",
          items: {
            anyOf: input.options.map((o) => ({
              const: o.value,
              title: o.label,
            })),
          },
        },
      };

      if (input.freeTextLabel) {
        properties.additionalInput = {
          type: "string",
          title: input.freeTextLabel,
        };
      }

      const result = await requestElicitation({
        message: input.question,
        requestedSchema: {
          type: "object",
          properties,
          required: ["selections"],
        },
      });

      if (result.action !== "accept" || !result.content) {
        throw new UserDeclinedError("The user declined to answer or dismissed the prompt.");
      }

      const selections = result.content.selections as string[] | undefined;
      const freeText = result.content.additionalInput as string | undefined;

      const parts: string[] = [];
      if (selections?.length) {
        const labelMap = new Map(input.options.map((o) => [o.value, o.label]));
        const labels = selections.map((v) => labelMap.get(v) ?? v);
        parts.push(`Selected: ${labels.join(", ")}`);
      }
      if (freeText) {
        parts.push(`Additional input: ${freeText}`);
      }

      return parts.length > 0
        ? parts.join("\n")
        : "The user submitted without selecting any options.";
    },
  }), {
    stages: [WILDCARD_STAGE],
    instruction:
      "Use this tool when the user's request is ambiguous and you need them to choose " +
      "among discrete options or provide additional context before proceeding.",
  });
}
