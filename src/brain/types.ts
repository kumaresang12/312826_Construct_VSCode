/**
 * Brain domain types — workflow stages, tool abstractions, and streaming events.
 *
 * Pure types with no external dependencies.
 *
 * ## Workflow Stage Ownership
 *
 * The Integration Hub owns the authoritative workflow stage graph
 * (stages, transitions, gates). Construct fetches the live list at runtime
 * via `transport/stages.ts` (`GET /v2/workflow/stages`). The constants
 * below are **compile-time fallbacks only** — used when the Hub is
 * unreachable and for TypeScript type derivation. They must not be
 * treated as the source of truth for stage definitions or transitions.
 *
 * @module brain/types
 */

/**
 * Compile-time fallback for workflow stages — used only when the Hub is
 * unreachable and for deriving the `WorkflowStage` type.
 *
 * **Source of truth: Integration Hub** (`reasoning/workflow.py`).
 * At runtime, stages are fetched via `transport/stages.ts`.
 */
export const WORKFLOW_STAGES = ['THINKING', 'PLAN_READY', 'APPROVED', 'COMPLETE'] as const;

/**
 * Compile-time fallback for agent categories — used only when the Hub is
 * unreachable and for deriving the `AgentCategory` type.
 *
 * **Source of truth: Integration Hub** (`routing/router.py`).
 * At runtime, categories are fetched via `transport/categories.ts`.
 */
export const AGENT_CATEGORIES = [
  'explorer',
  'architect',
  'coder',
  'debugger',
  'publisher',
  'executor',
] as const;

/** Agent category used for category-based routing in the Hub. */
export type AgentCategory = (typeof AGENT_CATEGORIES)[number];

/** Workflow stages that control LLM behavior, system instructions, and tool availability. */
export type WorkflowStage = (typeof WORKFLOW_STAGES)[number];

/** Stage at which the project must be published before advancing. */
export const WORKFLOW_STAGE_APPROVED: WorkflowStage = 'APPROVED';

/** Streaming events emitted by the brain during a chat turn. */
export type BrainEvent =
  | { type: 'thinking' }
  | { type: 'thinkingDelta'; text: string }
  | { type: 'textDelta'; text: string }
  | { type: 'toolStart'; name: string }
  | { type: 'toolUse'; name: string; input: Record<string, unknown> }
  | { type: 'toolRunning'; name: string }
  | { type: 'toolDone'; name: string }
  | { type: 'toolFailed'; name: string; error: string }
  | { type: 'toolResult'; name: string; result: string }
  | { type: 'done'; assistantContent: AssistantContent }
  | { type: 'error'; error: Error }
  /** IH v3 agent_activity lifecycle event (Thinking/Planning/Awaiting Review/Executing/Complete). */
  | {
      type: 'journeyLifecycle';
      eventStatus: string;
      eventMessage: string;
      data: Record<string, unknown>;
    }
  /** IH v3 execution_payload_ready — contains matched steps + agents ready to run. */
  | {
      type: 'executionPayloadReady';
      workflowId: string;
      executionPayload: Record<string, unknown>;
      /** 1-based plan version emitted by the backend on each approval/refinement cycle. */
      planVersion?: number;
      /** Total number of plan versions saved for this workflow so far. */
      planVersionCount?: number;
    }
  /** IH context_gathering — a form with question/options/freeText for the user to answer. */
  | {
      type: 'contextGathering';
      fields: Array<{
        name: string;
        fieldType: 'MULTI_SELECT' | 'TEXT' | string;
        label: string;
        options: Array<{ value: string; label: string }>;
      }>;
    }
  /** Executor step_completed event — contains markdown output for a completed step. */
  | {
      type: 'stepCompleted';
      stepNumber: number;
      output: string;
    }
  /** Executor step_started event — signals a step has begun executing. */
  | {
      type: 'stepStarted';
      stepNumber: number;
      stepName?: string;
    }
  /** Executor step_failed event — signals a step has failed. */
  | {
      type: 'stepFailed';
      stepNumber: number;
      error: string;
      stepName?: string;
    }
  /** Executor step_skipped event — signals a step was skipped (not a failure). */
  | {
      type: 'stepSkipped';
      stepNumber: number;
      stepName?: string;
    }
  /** Backend blocked execution because one or more steps lack agent/tool assignment. */
  | {
      type: 'executionBlocked';
      unmappedSteps: string[];
      message: string;
    }
  /** Backend blocked execution because adaptive agents are designated as primary for the affected steps. */
  | {
      type: 'adaptiveAgentBlocked';
      adaptiveSteps: string[];
      adaptiveStepCount: number;
      workflowId: string;
      executionPayload: Record<string, unknown>;
      message: string;
    }
  /** Adaptive agent notification — informational message about adaptive agent configuration. */
  | {
      type: 'adaptiveAgentNotification';
      eventMessage: string;
      workflowId: string;
      adaptiveAgentSteps: Array<{ stepNumber: string; stepName: string }>;
    }
  /** Adaptive agent configured — complete AgentCard ready for generation. */
  | {
      type: 'adaptiveAgentConfigured';
      agentCard: Record<string, unknown>;
      agentName: string;
      agentId: string;
    }
  /** Adaptive agent lifecycle — create/build/deploy completion signal from Integration Hub. */
  | ({ type: 'adaptiveAgentLifecycle' } & AdaptiveAgentLifecycleEvent)

/**
 * Payload of an Integration Hub `adaptive_agent_lifecycle` SSE event, emitted
 * when a create/build/deploy operation completes.
 */
export interface AdaptiveAgentLifecycleEvent {
  /** Operation + outcome, e.g. `build_completed`, `deploy_failed`. */
  eventStatus: string;
  /** Coarse outcome from the event data: `success` | `error` (may be empty). */
  status: string;
  /** Structured result payload (e.g. build → `image_name`, deploy → `agent_url`). */
  result: Record<string, unknown>;
  /** Human-readable message describing the outcome. */
  eventMessage: string;
  /** Agent ID from event data (e.g. `agent_solution_architect`). */
  agentId?: string;
  /** Human-readable agent name from event data (e.g. `Solution Architect`). */
  agentName?: string;
}

/** SDK-agnostic representation of an assistant response. */
export type AssistantContent = readonly AssistantBlock[];

/** Individual block within an assistant response. */
export type AssistantBlock =
  | { type: 'text'; text: string }
  | { type: 'tool_use'; id: string; name: string; input: unknown };
