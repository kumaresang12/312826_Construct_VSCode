/**
 * Tool metadata for hub-side policy and dynamic agent routing.
 *
 * Each tool carries a `_meta` property read by the Integration Hub for stage
 * filtering, gates, workflow roles, and category-based tool filtering. The Hub
 * strips `_meta` before forwarding to the Asset Marketplace.
 *
 * @module tools/meta
 */

import type { AgentCategory, WorkflowStage } from "../brain/types";

/** Wildcard: tool is available in every stage. Hub interprets `"*"` as all stages. */
export const WILDCARD_STAGE = '*' as const;

/** Metadata that a tool carries for hub-side workflow policy. */
export interface ToolMeta {
  /** Stages where this tool is allowed. Use `["*"]` for all stages. */
  readonly stages?: readonly (WorkflowStage | typeof WILDCARD_STAGE)[];
  /** When true, the tool is available in every stage regardless of `stages`. */
  readonly stageExempt?: boolean;
  /** Agent categories that may use this tool. Omit to make the tool category-agnostic. */
  readonly categories?: readonly AgentCategory[];
  /** Gate signal: successful use of this tool satisfies the named gate. */
  readonly gate?: {
    readonly satisfies: string;
    readonly markers: readonly string[];
  };
  /** Remove this tool when the named gate is already satisfied. */
  readonly removeWhenGateSatisfied?: string;
  /** Hub-recognized workflow role for stage transition logic. */
  readonly workflowRole?: "advance" | "return" | "getStage";
  /** Usage guidance injected into the system prompt when this tool is available. */
  readonly instruction?: string;
  /** When true, the tool must be gated behind user approval before execution. */
  readonly requiresApproval?: boolean;
}

/**
 * Attaches `_meta` to a tool definition.
 *
 * @param tool - The betaZodTool result or any tool object
 * @param meta - Workflow metadata for the hub
 * @returns A new object with the original tool properties plus `_meta`
 */
export function withMeta<T extends object>(tool: T, meta: ToolMeta): T & { _meta: ToolMeta } {
  return Object.assign({}, tool, { _meta: meta });
}
