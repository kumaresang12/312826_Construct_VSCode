/**
 * EventSink adapter for chat webview messages.
 *
 * Maps brain events to ChatWebviewMessage and posts them to the webview.
 *
 * @module services/chat/webview-sink
 */

import type { EventSink } from '../../brain/ports';
import type { BrainEvent } from '../../brain/types';
import type { ChatWebviewMessage } from './messages';

type PostFn = (msg: ChatWebviewMessage) => void;
type EventHandler = (post: PostFn, onTurnComplete: () => void, event: BrainEvent) => void;

/** Callback invoked when a step completes with markdown output. */
export type OnStepCompletedCallback = (stepNumber: number, output: string) => void;

/** Callback invoked when planner-gwp-001 emits its output artifacts. */
export type OnGwpPlannerOutputCallback = (markdown: string, specFiles: Record<string, string>) => void;

/** Callback invoked when codegen-gwp-002 emits generated source files. */
export type OnGwpCodegenOutputCallback = (files: Record<string, string>) => void;

/** Callback invoked when builder-gwp-003 emits its build result and log file. */
export type OnGwpBuilderOutputCallback = (logFile: { path: string; content: string } | null, deployedUrl?: string, status?: string) => void;

/** Callback invoked when tester-gwp-004 emits its test result and log file. */
export type OnGwpTesterOutputCallback = (logFile: { path: string; content: string } | null, passed?: boolean, summary?: string, status?: string) => void;

/** Callback invoked when a step begins executing. */
export type OnStepStartedCallback = (stepNumber: number, stepName?: string) => void;

/** Callback invoked when the backend requests a workspace action (clone or scan). */
export type OnWorkspaceActionCallback = (
  action: 'clone_repo' | 'scan_workspace',
  workflowId: string,
  url?: string
) => void;

const EVENT_HANDLERS: Record<string, EventHandler> = {
  thinking: (post) => post({ type: 'thinking' }),
  thinkingDelta: (post, _, e) =>
    post({
      type: 'thinkingDelta',
      text: (e as Extract<BrainEvent, { type: 'thinkingDelta' }>).text,
    }),
  textDelta: (post, _, e) =>
    post({
      type: 'textDelta',
      text: (e as Extract<BrainEvent, { type: 'textDelta' }>).text,
    }),
  toolStart: (post, _, e) =>
    post({
      type: 'toolStart',
      name: (e as Extract<BrainEvent, { type: 'toolStart' }>).name,
    }),
  toolUse: (post, _, e) => {
    const ev = e as Extract<BrainEvent, { type: 'toolUse' }>;
    post({ type: 'toolUse', name: ev.name, input: ev.input });
  },
  toolRunning: (post, _, e) =>
    post({
      type: 'toolRunning',
      name: (e as Extract<BrainEvent, { type: 'toolRunning' }>).name,
    }),
  toolDone: (post, _, e) =>
    post({
      type: 'toolDone',
      name: (e as Extract<BrainEvent, { type: 'toolDone' }>).name,
    }),
  toolFailed: (post, _, e) => {
    const ev = e as Extract<BrainEvent, { type: 'toolFailed' }>;
    post({ type: 'toolFailed', name: ev.name, error: ev.error });
  },
  toolResult: (post, _, e) => {
    const ev = e as Extract<BrainEvent, { type: 'toolResult' }>;
    post({ type: 'toolResult', name: ev.name, result: ev.result });
  },
  journeyLifecycle: (post, _, e) => {
    const ev = e as Extract<BrainEvent, { type: 'journeyLifecycle' }>;
    post({
      type: 'journeyLifecycle',
      eventStatus: ev.eventStatus,
      eventMessage: ev.eventMessage,
      data: ev.data,
    });
  },
  contextGathering: (post, _, e) => {
    const ev = e as Extract<BrainEvent, { type: 'contextGathering' }>;
    post({ type: 'contextGathering', fields: ev.fields });
  },
  stepStarted: (post, _, e) => {
    const ev = e as Extract<BrainEvent, { type: 'stepStarted' }>;
    post({ type: 'stepStarted', stepNumber: ev.stepNumber, stepName: ev.stepName });
  },
  done: (post, onTurnComplete) => {
    post({ type: 'messageDone' });
    onTurnComplete();
  },
  error: (post, _, e) =>
    post({
      type: 'error',
      message: (e as Extract<BrainEvent, { type: 'error' }>).error.message,
    }),
};

/**
 * Creates an EventSink that forwards brain events to the chat webview.
 *
 * @param post - Function to post messages to the webview
 * @param onTurnComplete - Callback invoked when the turn completes
 * @param onExecutionPayloadReady - Optional callback invoked on the extension host
 *   when an execution_payload_ready event arrives (e.g. to write a journey file)
 * @param onStepCompleted - Optional callback invoked when a step completes with markdown output
 * @param onStepStarted - Optional callback invoked when a step begins executing
 * @returns EventSink implementation for the brain turn orchestrator
 */
export function createWebviewSink(
  post: PostFn,
  onTurnComplete: () => void,
  onExecutionPayloadReady?: (
    workflowId: string,
    payload: Record<string, unknown>,
    planVersion?: number,
    planVersionCount?: number
  ) => void,
  onStepCompleted?: OnStepCompletedCallback,
  onConversationTitle?: (title: string, workflowId?: string) => void,
  onStepStarted?: OnStepStartedCallback,
  onGwpPlannerOutput?: OnGwpPlannerOutputCallback,
  onGwpCodegenOutput?: OnGwpCodegenOutputCallback,
  onGwpBuilderOutput?: OnGwpBuilderOutputCallback,
  onGwpTesterOutput?: OnGwpTesterOutputCallback,
  onWorkspaceAction?: OnWorkspaceActionCallback,
): EventSink {
  return {
    emit(event) {
      if (event.type === 'executionPayloadReady') {
        const ev = event as Extract<BrainEvent, { type: 'executionPayloadReady' }>;
        post({
          type: 'executionPayloadReady',
          workflowId: ev.workflowId,
          executionPayload: ev.executionPayload,
          planVersion: ev.planVersion,
          planVersionCount: ev.planVersionCount,
        });
        onExecutionPayloadReady?.(
          ev.workflowId,
          ev.executionPayload,
          ev.planVersion,
          ev.planVersionCount
        );
        return;
      }

      if (event.type === 'journeyLifecycle') {
        const ev = event as Extract<BrainEvent, { type: 'journeyLifecycle' }>;
        // conversation_title is included in data when eventStatus === 'Awaiting Review'
        if (ev.eventStatus === 'Awaiting Review') {
          const title = ev.data['conversation_title'];
          const workflowId = ev.data['workflow_id'];
          if (typeof title === 'string' && title.length > 0) {
            onConversationTitle?.(title, typeof workflowId === 'string' ? workflowId : undefined);
          }
        }
      }

      if (event.type === 'executionBlocked') {
        const ev = event as Extract<BrainEvent, { type: 'executionBlocked' }>;
        post({ type: 'executionBlocked', unmappedSteps: ev.unmappedSteps, message: ev.message });
        return;
      }

      // Handle stepCompleted events from the executor - write MD files
      if (event.type === 'stepCompleted') {
        const ev = event as Extract<BrainEvent, { type: 'stepCompleted' }>;
        onStepCompleted?.(ev.stepNumber, ev.output);
        // Don't return - let it fall through to handler if needed
      }

      // Handle gwpPlannerOutput — write markdown + spec files into output folder
      if (event.type === 'gwpPlannerOutput') {
        const ev = event as Extract<BrainEvent, { type: 'gwpPlannerOutput' }>;
        onGwpPlannerOutput?.(ev.markdown, ev.specFiles);
        return;
      }

      // Handle gwpCodegenOutput — write generated source files into output/data/ folder
      if (event.type === 'gwpCodegenOutput') {
        const ev = event as Extract<BrainEvent, { type: 'gwpCodegenOutput' }>;
        onGwpCodegenOutput?.(ev.files);
        return;
      }

      // Handle gwpBuilderOutput — write build log file into output folder
      if (event.type === 'gwpBuilderOutput') {
        const ev = event as Extract<BrainEvent, { type: 'gwpBuilderOutput' }>;
        onGwpBuilderOutput?.(ev.logFile, ev.deployedUrl, ev.status);
        return;
      }

      // Handle gwpTesterOutput — write test log file into output folder
      if (event.type === 'gwpTesterOutput') {
        const ev = event as Extract<BrainEvent, { type: 'gwpTesterOutput' }>;
        onGwpTesterOutput?.(ev.logFile, ev.passed, ev.summary, ev.status);
        return;
      }

      // Handle workspace_action — delegate to host; do NOT forward to webview (host-only side-effect).
      if (event.type === 'workspaceAction') {
        const ev = event as Extract<BrainEvent, { type: 'workspaceAction' }>;
        onWorkspaceAction?.(ev.action, ev.workflowId, ev.url);
        return;
      }

      // Handle stepStarted events — notify the host for live board updates
      if (event.type === 'stepStarted') {
        const ev = event as Extract<BrainEvent, { type: 'stepStarted' }>;
        onStepStarted?.(ev.stepNumber, ev.stepName);
        // Don't return - let it fall through to the EVENT_HANDLERS post
      }

      const handler = EVENT_HANDLERS[event.type];
      if (handler) {
        handler(post, onTurnComplete, event);
      }
    },
  };
}
