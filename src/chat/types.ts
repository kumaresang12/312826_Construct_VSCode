/**
 * Chat message and session types aligned with Anthropic SDK.
 * @module chat/types
 */

import type Anthropic from "@anthropic-ai/sdk";
import type { BetaToolUnion } from "@anthropic-ai/sdk/resources/beta";
import type { BetaRunnableTool } from "@anthropic-ai/sdk/lib/tools/BetaRunnableTool";

/** Anthropic SDK message parameter (user or assistant turn). */
export type MessageParam = Anthropic.MessageParam;

/** Union of all supported tool types (Anthropic-defined or runnable). */
export type ChatTool = BetaToolUnion | BetaRunnableTool<unknown>;

/**
 * Chat session with a unique ID and append-only message history.
 *
 * The `messages` array is mutated in place by `addMessage` and the turn orchestrator.
 * The session is created once per view lifetime and reused across prompts.
 */
export interface Session {
  /** Unique session identifier (UUID v4). */
  readonly id: string;
  /** Message history; mutated in place by addMessage and the turn orchestrator. */
  messages: MessageParam[];
  /** Display title derived from first user message; used for panel tab label. */
  displayTitle?: string;
}
