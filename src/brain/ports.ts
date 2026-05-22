/**
 * Brain port interfaces — abstractions for model execution, event emission,
 * and tool execution.
 *
 * Adapters outside the brain implement these ports.
 * @module brain/ports
 */

import type { AssistantContent, BrainEvent } from './types';

/** Async callback that shows an approval prompt and resolves to whether the user accepted. */
export type RequestApproval = (message: string) => Promise<boolean>;

/**
 * Executes a tool by name and returns the serialized result string.
 * Implementations look up the tool runner in a registry built from the
 * resolved tool catalog at the start of each turn.
 */
export interface ToolExecutor {
  /**
   * @param name - Registered tool name
   * @param input - Parsed tool input (deserialized from the LLM response)
   * @returns Serialized result text for the model's next turn
   */
  run(name: string, input: unknown): Promise<string>;
}

/** Abstraction over the LLM execution loop. */
export interface ModelPort {
  /**
   * Executes a streaming chat turn.
   *
   * @param params - Turn parameters (messages, tools, system prompt, model ID)
   * @param emit - Callback to emit streaming events during execution
   * @returns The assistant's response content blocks (text and tool_use)
   */
  runTurn(
    params: {
      messages: readonly unknown[];
      tools: readonly unknown[];
      system?: string;
      model: string;
      /** Extra fields merged into the request body (e.g. `_agents`). */
      extraBody?: Record<string, unknown>;
    },
    emit: (event: BrainEvent) => void,
    signal?: AbortSignal
  ): Promise<AssistantContent>;
}

/**
 * Output channel for brain streaming events.
 * Adapters forward events to the chat webview (e.g. text deltas, tool progress).
 */
export interface EventSink {
  emit(event: BrainEvent): void;
}

/**
 * Refreshed turn context returned when the workflow stage changes mid-turn.
 * Contains updated tool schemas, system prompt, and executor for the new stage.
 */
export interface TurnContextRefresh {
  tools: readonly unknown[];
  system: string;
  executor: ToolExecutor;
}

// ---------------------------------------------------------------------------
// Enterprise Memory port — used by Ask Mode to retrieve knowledge-base chunks
// ---------------------------------------------------------------------------

/**
 * A single document chunk retrieved from enterprise memory (Milvus / EM service).
 * The mock adapter sources these from the local Method One JSON files under
 * `data/method_one_plans/`. The real adapter calls EM over HTTP.
 */
export interface EMChunk {
  /** Knowledge domain / file source (e.g. "sap-core", "generative-ai-agent-delivery"). */
  source: string;
  /** Delivery phase (e.g. "Phase 1: Design & Implement"). */
  phase: string;
  /** Method step name. */
  stepName: string;
  /** Excerpt from the step description (truncated for context-window budgeting). */
  stepDescription: string;
  /** Relevance score — higher is more relevant. Raw keyword-match count in mock. */
  score: number;
}

/**
 * Port for enterprise memory retrieval (vector search abstraction).
 *
 * Real adapter  : calls Milvus via the Enterprise Memory service over HTTP.
 * Mock adapter  : keyword-scores the local Method One JSON files in `data/`.
 *
 * Ask Mode always calls this port first; the retrieved chunks are injected into
 * the model turn as grounding context so the LLM (or mock) never fabricates.
 */
export interface EnterpriseMemoryPort {
  /**
   * Searches the knowledge base for chunks relevant to `query`.
   *
   * @param query - Natural-language question from the user
   * @param topK  - Maximum number of chunks to return (default 5)
   * @returns Ranked chunks, most relevant first; empty array when nothing found
   */
  search(query: string, topK?: number): Promise<EMChunk[]>;
}
