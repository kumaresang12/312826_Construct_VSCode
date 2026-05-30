/**
 * Pure turn orchestration — builds instructions, calls the model, drives the
 * tool-call loop, and emits events.
 *
 * No session mutation, no SDK imports, no UI calls.
 * @module brain/turn
 */

import { UserDeclinedError } from '../util/errors';
import type { EventSink, ModelPort, ToolExecutor, TurnContextRefresh } from './ports';
import type { AssistantBlock, AssistantContent, BrainEvent } from './types';

/** Maximum number of tool-loop iterations before the brain bails out. */
const MAX_TOOL_ITERATIONS = 25;

/**
 * Builds the tool-result turn that is appended to the conversation after
 * tool execution. Uses the Anthropic message shape
 * (`{role: "user", content: [{type: "tool_result", …}]}`) because all
 * current session stores use that format.
 *
 * @internal
 */
function buildToolResultMessages(
  results: readonly { toolUseId: string; result: string }[]
): unknown[] {
  return [
    {
      role: 'user',
      content: results.map((r) => ({
        type: 'tool_result',
        tool_use_id: r.toolUseId,
        content: r.result,
      })),
    },
  ];
}

/**
 * Executes a brain turn with a tool-call loop.
 *
 * 1. Calls `model.runTurn()` — yields `AssistantContent`.
 * 2. If the response contains `tool_use` blocks **and** an executor is
 *    provided, runs each tool, builds `tool_result` messages, appends them
 *    to the conversation, and calls `model.runTurn()` again (up to
 *    {@link MAX_TOOL_ITERATIONS}).
 * 3. When no `tool_use` blocks remain (or no executor), emits `done`.
 *
 * The caller is responsible for session mutation (appending the returned content).
 *
 * @param model - Model port for LLM execution
 * @param sink - Event sink for streaming events
 * @param params - Turn parameters
 * @param params.system - Optional system instructions (hub may inject server-side instructions)
 * @param executor - Optional tool executor; when absent, tool_use blocks are
 *                   returned without execution (legacy / agentic-server mode).
 * @param refreshContext - Optional callback invoked after each tool-execution
 *   batch. When the workflow stage changes mid-turn (e.g. via advance_workflow),
 *   this returns updated tools, system prompt, and executor for the new stage.
 *   Return `null` when no refresh is needed.
 * @returns The assistant's final response content blocks
 * @throws Rethrows after emitting a `error` event on `sink` for any failure during
 *   `model.runTurn` or tool execution
 */
export async function executeBrainTurn(
  model: ModelPort,
  sink: EventSink,
  params: {
    messages: readonly unknown[];
    tools: readonly unknown[];
    system?: string;
    modelId: string;
    extraBody?: Record<string, unknown>;
  },
  executor?: ToolExecutor,
  refreshContext?: () => Promise<TurnContextRefresh | null>,
  signal?: AbortSignal
): Promise<AssistantContent> {
  let system = params.system;
  let tools: readonly unknown[] = params.tools;
  let currentExecutor = executor;
  const extraBody = params.extraBody;

  // Mutable copy of the conversation so the tool loop can append messages.
  const messages: unknown[] = [...params.messages];

  repairOrphanedToolUse(messages);

  // Accumulate text generated in the current LLM call so partial output
  // can be returned to the user if the turn is aborted mid-stream.
  let partialText = '';
  const trackingEmit = (event: BrainEvent) => {
    if (event.type === 'textDelta') {
      partialText += event.text;
    }
    sink.emit(event);
  };

  try {
    let content = await model.runTurn(
      { messages, tools, system, model: params.modelId, extraBody },
      trackingEmit,
      signal
    );

    // --- Tool loop ---
    let iterations = 0;
    while (currentExecutor && hasToolUse(content) && iterations < MAX_TOOL_ITERATIONS) {
      iterations++;

      // Append the assistant turn to the conversation.
      messages.push({
        role: 'assistant',
        content: content.map(blockToMessageContent),
      });

      // Execute every tool_use block.
      const results: { toolUseId: string; result: string }[] = [];
      let userDeclined = false;
      for (const block of content) {
        if (block.type !== 'tool_use') {
          continue;
        }
        if (signal?.aborted) {
          userDeclined = true;
          break;
        }
        sink.emit({ type: 'toolRunning', name: block.name });
        try {
          const result = await currentExecutor.run(block.name, block.input);
          results.push({ toolUseId: block.id, result });
          sink.emit({ type: 'toolResult', name: block.name, result });
          sink.emit({ type: 'toolDone', name: block.name });
        } catch (err) {
          if (err instanceof UserDeclinedError) {
            results.push({ toolUseId: block.id, result: err.message });
            sink.emit({ type: 'toolResult', name: block.name, result: err.message });
            sink.emit({ type: 'toolDone', name: block.name });
            userDeclined = true;
            break;
          }
          const msg = err instanceof Error ? err.message : String(err);
          results.push({ toolUseId: block.id, result: `Error: ${msg}` });
          sink.emit({ type: 'toolFailed', name: block.name, error: msg });
        }
      }

      if (userDeclined) {
        for (const block of content) {
          if (block.type === 'tool_use' && !results.some((r) => r.toolUseId === block.id)) {
            const skipMsg = 'Skipped — user cancelled.';
            results.push({ toolUseId: block.id, result: skipMsg });
            sink.emit({ type: 'toolResult', name: block.name, result: skipMsg });
            sink.emit({ type: 'toolDone', name: block.name });
          }
        }
        messages.push(...buildToolResultMessages(results));
        const textOnly: AssistantContent = content.filter(
          (b) => b.type === 'text' && b.text.length > 0
        );
        const finalContent: AssistantContent =
          textOnly.length > 0
            ? textOnly
            : [{ type: 'text', text: 'Tool execution was cancelled.' }];
        sink.emit({ type: 'done', assistantContent: finalContent });
        return finalContent;
      }

      if (signal?.aborted) {
        messages.push(...buildToolResultMessages(results));
        const textOnly: AssistantContent = content.filter(
          (b) => b.type === 'text' && b.text.length > 0
        );
        const finalContent: AssistantContent =
          textOnly.length > 0 ? textOnly : [{ type: 'text', text: 'Turn was aborted.' }];
        sink.emit({ type: 'done', assistantContent: finalContent });
        return finalContent;
      }

      // Refresh tools, system prompt, and executor if the stage changed.
      if (refreshContext) {
        const refreshed = await refreshContext();
        if (refreshed) {
          tools = refreshed.tools;
          system = refreshed.system;
          currentExecutor = refreshed.executor;
        }
      }

      // Append tool results and call the model again.
      messages.push(...buildToolResultMessages(results));

      sink.emit({ type: 'thinking' });

      // Reset partial text tracker for the new LLM call.
      partialText = '';
      content = await model.runTurn(
        { messages, tools, system, model: params.modelId, extraBody },
        trackingEmit,
        signal
      );
    }

    const finalContent = stripOrphanedToolUse(content);
    sink.emit({ type: 'done', assistantContent: finalContent });
    return finalContent;
  } catch (err) {
    if (signal?.aborted) {
      // Return whatever text was generated before the abort so the user
      // sees their partial response and the session stays meaningful.
      const partial = partialText.trim();
      const cancelled: AssistantContent = partial
        ? [{ type: 'text', text: partial }]
        : [{ type: 'text', text: '(Generation stopped.)' }];
      sink.emit({ type: 'done', assistantContent: cancelled });
      return cancelled;
    }
    const error = err instanceof Error ? err : new Error(String(err));
    throw error;
  }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Returns `true` when at least one block is a tool_use request. */
function hasToolUse(content: AssistantContent): boolean {
  return content.some((b) => b.type === 'tool_use');
}

/** Maps an AssistantBlock to the shape stored in conversation messages. */
function blockToMessageContent(block: AssistantBlock): unknown {
  if (block.type === 'text') {
    return { type: 'text', text: block.text };
  }
  return { type: 'tool_use', id: block.id, name: block.name, input: block.input };
}

/**
 * Strips `tool_use` blocks from content that will be returned to the caller.
 * When the tool loop exits (max iterations, lost executor) the last model
 * response may still contain `tool_use` — those must never reach the session
 * because the next user message would lack the required `tool_result`.
 */
function stripOrphanedToolUse(content: AssistantContent): AssistantContent {
  if (!hasToolUse(content)) {
    return content;
  }
  const textOnly: AssistantContent = content.filter(
    (b): b is AssistantBlock & { type: 'text' } => b.type === 'text' && b.text.length > 0
  );
  return textOnly.length > 0
    ? textOnly
    : [{ type: 'text', text: '(Reached tool iteration limit.)' }];
}

/**
 * Walks the messages array and injects synthetic `tool_result` entries for
 * any assistant `tool_use` blocks that are not followed by a matching
 * `tool_result` in the next user message.  Mutates `messages` in place.
 *
 * This heals sessions corrupted by earlier bugs or unexpected interruptions.
 */
function repairOrphanedToolUse(messages: unknown[]): void {
  for (let i = 0; i < messages.length; i++) {
    const msg = messages[i] as { role?: string; content?: unknown[] } | undefined;
    if (msg?.role !== 'assistant' || !Array.isArray(msg.content)) {
      continue;
    }

    const toolUseIds: string[] = [];
    for (const block of msg.content) {
      const b = block as Record<string, unknown>;
      if (b.type === 'tool_use' && typeof b.id === 'string') {
        toolUseIds.push(b.id);
      }
    }

    if (toolUseIds.length === 0) {
      continue;
    }

    const next = messages[i + 1] as { role?: string; content?: unknown[] } | undefined;
    const existingResultIds = new Set<string>();
    if (next?.role === 'user' && Array.isArray(next.content)) {
      for (const block of next.content) {
        const b = block as Record<string, unknown>;
        if (b.type === 'tool_result' && typeof b.tool_use_id === 'string') {
          existingResultIds.add(b.tool_use_id);
        }
      }
    }

    const missingIds = toolUseIds.filter((id) => !existingResultIds.has(id));
    if (missingIds.length === 0) {
      continue;
    }

    const syntheticResults = missingIds.map((id) => ({
      type: 'tool_result',
      tool_use_id: id,
      content: 'Error: tool execution was interrupted.',
    }));

    if (next?.role === 'user' && Array.isArray(next.content)) {
      next.content.push(...syntheticResults);
    } else {
      messages.splice(i + 1, 0, { role: 'user', content: syntheticResults });
    }
  }
}
