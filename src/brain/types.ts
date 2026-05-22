/**
 * Brain domain types — workflow stages, tool abstractions, and streaming events.
 *
 * Pure types with no external dependencies.
 *
 * ## Workflow Stage Ownership
 *
 * The Integration Hub owns the authoritative workflow stage graph
 * (stages, transitions, gates). Canvas fetches the live list at runtime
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
  /** GWP planner output — markdown summary, spec files, and plan from planner-gwp-001. */
  | {
      type: 'gwpPlannerOutput';
      markdown: string;
      specFiles: Record<string, string>;
      plan: unknown;
    }
  /** GWP codegen output — generated source files from codegen-gwp-002. */
  | {
      type: 'gwpCodegenOutput';
      files: Record<string, string>;
    }
  /** GWP builder output — build result and log file from builder-gwp-003. */
  | {
      type: 'gwpBuilderOutput';
      logFile: { path: string; content: string } | null;
      deployedUrl?: string;
      status?: string;
    }
  /** GWP tester output — test result and log file from tester-gwp-004. */
  | {
      type: 'gwpTesterOutput';
      logFile: { path: string; content: string } | null;
      passed?: boolean;
      summary?: string;
      status?: string;
    }
  /** Backend blocked execution because one or more steps lack agent/tool assignment. */
  | {
      type: 'executionBlocked';
      unmappedSteps: string[];
      message: string;
    }
  /**
   * Backend requests a workspace action before continuing.
   *
   *  - `clone_repo`      → backend keeps streaming; FE clones in the background.
   *  - `scan_workspace`  → backend halts ([DONE] follows immediately); FE scans a
   *                        local folder, then re-sends the request with source_code.
   */
  | {
      type: 'workspaceAction';
      action: 'clone_repo' | 'scan_workspace';
      workflowId: string;
      /** Present only when action === 'clone_repo'. */
      url?: string;
    };

/** SDK-agnostic representation of an assistant response. */
export type AssistantContent = readonly AssistantBlock[];

/** Individual block within an assistant response. */
export type AssistantBlock =
  | { type: 'text'; text: string }
  | { type: 'tool_use'; id: string; name: string; input: unknown };
