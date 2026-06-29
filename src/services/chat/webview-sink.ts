/**
 * EventSink adapter for chat webview messages.
 *
 * Maps brain events to ChatWebviewMessage and posts them to the webview.
 *
 * @module services/chat/webview-sink
 */

import type { EventSink } from '../../brain/ports';
import type { AdaptiveAgentLifecycleEvent, BrainEvent } from '../../brain/types';
import type { ChatWebviewMessage } from './messages';

type PostFn = (msg: ChatWebviewMessage) => void;
type EventHandler = (post: PostFn, onTurnComplete: () => void, event: BrainEvent) => void;

/** Callback invoked when a step completes with markdown output. */
export type OnStepCompletedCallback = (stepNumber: number, output: string) => void;

/** Callback invoked when a step begins executing. */
export type OnStepStartedCallback = (stepNumber: number, stepName?: string) => void;

/** Callback invoked when a step fails. */
export type OnStepFailedCallback = (stepNumber: number, error: string, stepName?: string) => void;

/** Callback invoked when a step is skipped (not a failure). */
export type OnStepSkippedCallback = (stepNumber: number, stepName?: string) => void;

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
  adaptiveAgentConfigured: (post, _, e) => {
    const ev = e as Extract<BrainEvent, { type: 'adaptiveAgentConfigured' }>;
    post({
      type: 'adaptiveAgentConfigured',
      agentCard: ev.agentCard,
      agentName: ev.agentName,
      agentId: ev.agentId,
    });
  },
};

/**
 * Creates an EventSink that forwards brain events to the chat webview.
 *
 * @param post - Function to post messages to the webview
 * @param onTurnComplete - Callback invoked when the turn completes
 * @param onExecutionPayloadReady - Optional callback invoked on the extension host
 *   when an execution_payload_ready event arrives (e.g. to write a journey file)
 * @param onStepCompleted - Optional callback invoked when a step completes with markdown output
 * @param onConversationTitle - Optional callback invoked when a conversation title is available
 * @param onStepStarted - Optional callback invoked when a step begins executing
 * @param onJourneyThinking - Optional callback invoked when the journey is in a thinking state
 * @param onExecutionBlocked - Optional callback invoked when execution is blocked due to unmapped steps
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
  onStepFailed?: OnStepFailedCallback,
  onJourneyThinking?: () => void,
  onExecutionBlocked?: (unmappedSteps: string[], message: string) => void,
  onStepSkipped?: OnStepSkippedCallback,
  onAdaptiveAgentLifecycle?: (ev: AdaptiveAgentLifecycleEvent) => void,
  onAdaptiveAgentBlocked?: (adaptiveSteps: string[], adaptiveStepCount: number, workflowId: string, executionPayload: Record<string, unknown>, message: string) => void,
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
        // Notify host to show OrbitLoader on any open board panels during thinking/planning.
        if (ev.eventStatus === 'Thinking' || ev.eventStatus === 'Planning') {
          onJourneyThinking?.();
        }
      }

      if (event.type === 'executionBlocked') {
        const ev = event as Extract<BrainEvent, { type: 'executionBlocked' }>;
        post({ type: 'executionBlocked', unmappedSteps: ev.unmappedSteps, message: ev.message });
        return;
      }

      if (event.type === 'adaptiveAgentBlocked') {
        const ev = event as Extract<BrainEvent, { type: 'adaptiveAgentBlocked' }>;
        post({ type: 'adaptiveAgentBlocked', adaptiveSteps: ev.adaptiveSteps, adaptiveStepCount: ev.adaptiveStepCount, workflowId: ev.workflowId, executionPayload: ev.executionPayload, message: ev.message });
        onAdaptiveAgentBlocked?.(ev.adaptiveSteps, ev.adaptiveStepCount, ev.workflowId, ev.executionPayload, ev.message);
        return;
      }

      if (event.type === 'adaptiveAgentNotification') {
        const ev = event as Extract<BrainEvent, { type: 'adaptiveAgentNotification' }>;
        post({
          type: 'adaptiveAgentNotification',
          eventMessage: ev.eventMessage,
          workflowId: ev.workflowId,
          adaptiveAgentSteps: ev.adaptiveAgentSteps,
        });
        return;
      }

      // IH create/build/deploy completion — routed to the host (admin panel),
      // not the chat webview.
      if (event.type === 'adaptiveAgentLifecycle') {
        const ev = event as Extract<BrainEvent, { type: 'adaptiveAgentLifecycle' }>;
        onAdaptiveAgentLifecycle?.({
          eventStatus: ev.eventStatus,
          status: ev.status,
          result: ev.result,
          eventMessage: ev.eventMessage,
          agentId: ev.agentId,
          agentName: ev.agentName,
        });
        return;
      }

      // Handle stepCompleted events from the executor - write MD files
      if (event.type === 'stepCompleted') {
        const ev = event as Extract<BrainEvent, { type: 'stepCompleted' }>;
        onStepCompleted?.(ev.stepNumber, ev.output);
        // Don't return - let it fall through to handler if needed
      }

      // Handle stepStarted events — notify the host for live board updates
      if (event.type === 'stepStarted') {
        const ev = event as Extract<BrainEvent, { type: 'stepStarted' }>;
        onStepStarted?.(ev.stepNumber, ev.stepName);
        // Don't return - let it fall through to the EVENT_HANDLERS post
      }

      // Handle stepFailed events — notify the host to mark board activity as failed
      if (event.type === 'stepFailed') {
        const ev = event as Extract<BrainEvent, { type: 'stepFailed' }>;
        onStepFailed?.(ev.stepNumber, ev.error, ev.stepName);
        return;
      }

      // Handle stepSkipped events — notify the host to mark board activity as skipped
      if (event.type === 'stepSkipped') {
        const ev = event as Extract<BrainEvent, { type: 'stepSkipped' }>;
        onStepSkipped?.(ev.stepNumber, ev.stepName);
        return;
      }

      const handler = EVENT_HANDLERS[event.type];
      if (handler) {
        handler(post, onTurnComplete, event);
      }
    },
  };
}
