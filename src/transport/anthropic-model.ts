/**
 * Anthropic SDK adapter implementing the brain's ModelPort.
 *
 * Uses a **single-call** streaming approach (`client.messages.stream()`).
 * The tool-call loop is driven by the brain layer (`executeBrainTurn`);
 * this adapter only handles one request → one streamed response.
 *
 * @module transport/anthropic-model
 */

import type Anthropic from "@anthropic-ai/sdk";
import type { RawMessageStreamEvent } from "@anthropic-ai/sdk/resources";
import type { ModelPort } from "../brain/ports";
import type { AssistantContent } from "../brain/types";

/** Default max tokens for the LLM response (sized to accommodate thinking budget). */
const DEFAULT_MAX_TOKENS = 16_000;

/**
 * Creates a ModelPort backed by the Anthropic SDK (single-call, no internal tool loop).
 *
 * The adapter streams via `client.messages.stream()` and forwards chunks through
 * `emit` as `BrainEvent` values. Tool execution is **not** handled here — the brain drives
 * the tool loop externally via {@link ToolExecutor}.
 *
 * @param client - Configured Anthropic client instance
 * @returns ModelPort implementation
 */
export function createAnthropicModelPort(client: Anthropic): ModelPort {
  return {
    async runTurn(params, emit, signal) {
      const stream = client.messages.stream(
        {
          model: params.model,
          max_tokens: DEFAULT_MAX_TOKENS,
          messages: params.messages as Anthropic.MessageParam[],
          tools: params.tools as Anthropic.Tool[],
          ...(params.system ? { system: params.system } : {}),
          ...(params.extraBody ?? {}),
        } as Anthropic.MessageCreateParams,
        signal ? { signal } : undefined,
      );

      stream.on("thinking", (delta) => emit({ type: "thinkingDelta", text: delta }));
      stream.on("text", (delta) => emit({ type: "textDelta", text: delta }));

      stream.on("streamEvent", (event: RawMessageStreamEvent) => {
        if (event.type === "content_block_start" && event.content_block.type === "tool_use") {
          emit({ type: "toolStart", name: event.content_block.name });
        }
      });

      stream.on("contentBlock", (block) => {
        if (block.type === "tool_use") {
          emit({
            type: "toolUse",
            name: block.name,
            input: block.input as Record<string, unknown>,
          });
        }
      });

      const finalMessage = await stream.finalMessage();

      const content: AssistantContent = finalMessage.content
        .filter((block) => block.type === "text" || block.type === "tool_use")
        .map((block) => {
          if (block.type === "text") {
            return { type: "text" as const, text: block.text };
          }
          const tu = block as Anthropic.ToolUseBlock;
          return {
            type: "tool_use" as const,
            id: tu.id,
            name: tu.name,
            input: tu.input,
          };
        });

      return content;
    },
  };
}
