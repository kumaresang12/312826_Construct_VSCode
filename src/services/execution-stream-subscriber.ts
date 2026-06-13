/**
 * Subscribes to the Hub's persistent execution SSE stream.
 *
 * `POST /v1/execute/stream` emits the same `step_lifecycle` SSE events
 * as the chat-based execution path, and stays open until the journey
 * completes or is cancelled.  This subscriber is used to keep the board
 * in sync after a pause/resume cycle — the resume chat-ack closes the
 * original stream, so we re-subscribe here to continue receiving events.
 *
 * @module services/execution-stream-subscriber
 */

import { hubFetch } from '../transport/hub-fetch';

export interface ExecutionStreamCallbacks {
  onStepStarted?: (stepNumber: number, stepName?: string) => void;
  onStepCompleted?: (stepNumber: number, output: string) => void;
  onStepFailed?: (stepNumber: number, error: string, stepName?: string) => void;
  onStepSkipped?: (stepNumber: number, stepName?: string) => void;
  /**
   * Forwarded from `agent_activity` SSE events.  These drive the "Executing
   * Step X" bullet points inside the chat thinking block.
   * Maps directly to the `journeyLifecycle` webview message.
   */
  onAgentActivity?: (
    eventStatus: string,
    eventMessage: string,
    data: Record<string, unknown>
  ) => void;
  /**
   * Forwarded from `journey_lifecycle` SSE events (phase-level status like
   * Validating / Executing / Complete).  Maps to the `journeyLifecycle`
   * webview message.
   */
  onJourneyLifecycle?: (
    eventStatus: string,
    eventMessage: string,
    data: Record<string, unknown>
  ) => void;
  /** Called when the stream closes (completed, failed, or aborted). */
  onDone?: () => void;
}

/**
 * Parses a `step_lifecycle started` SSE data payload and returns step info,
 * or null when the event doesn't match.
 */
function parseStepStarted(
  event: Record<string, unknown>
): { stepNumber: number; stepName?: string } | null {
  if (
    event.type !== 'event' ||
    event.eventName !== 'step_lifecycle' ||
    (event.eventStatus !== 'started' && event.eventStatus !== 'step_started')
  ) {
    return null;
  }
  const dataObj =
    typeof event.data === 'object' && event.data !== null
      ? (event.data as Record<string, unknown>)
      : null;
  const stepName =
    dataObj && typeof dataObj.step_name === 'string' ? dataObj.step_name : undefined;
  let stepNum: number | null = null;
  if (dataObj) {
    if (typeof dataObj.step_number === 'number') {
      stepNum = dataObj.step_number;
    } else if (typeof dataObj.step_number === 'string') {
      const m = String(dataObj.step_number).match(/\d+/);
      if (m) { stepNum = parseInt(m[0], 10); }
    }
  }
  if (stepNum === null) { return null; }
  return { stepNumber: stepNum, stepName };
}

/**
 * Parses a `step_lifecycle completed` SSE data payload.
 */
function parseStepCompleted(
  event: Record<string, unknown>
): { stepNumber: number; output: string } | null {
  if (event.type !== 'event' || event.eventName !== 'step_lifecycle' || event.eventStatus !== 'completed') {
    return null;
  }
  const stepOutput = typeof event.step_output === 'string' ? event.step_output : null;
  const resultObj =
    typeof event.result === 'object' && event.result !== null
      ? (event.result as Record<string, unknown>)
      : null;
  const resultOutput = resultObj && typeof resultObj.output === 'string' ? resultObj.output : null;
  const dataObj =
    typeof event.data === 'object' && event.data !== null
      ? (event.data as Record<string, unknown>)
      : null;
  const dataOutput = dataObj && typeof dataObj.output === 'string' ? dataObj.output : null;
  const output = stepOutput ?? resultOutput ?? dataOutput ?? '';

  let stepNum: number | null = null;
  const stepObj =
    typeof event.step === 'object' && event.step !== null
      ? (event.step as Record<string, unknown>)
      : null;
  if (stepObj) {
    if (typeof stepObj.step_number === 'number') {
      stepNum = stepObj.step_number;
    } else if (typeof stepObj.step_number === 'string') {
      const m = String(stepObj.step_number).match(/\d+/);
      if (m) { stepNum = parseInt(m[0], 10); }
    }
  }
  if (stepNum === null && dataObj) {
    if (typeof dataObj.step_number === 'number') {
      stepNum = dataObj.step_number;
    } else if (typeof dataObj.step_number === 'string') {
      const m = String(dataObj.step_number).match(/\d+/);
      if (m) { stepNum = parseInt(m[0], 10); }
    }
  }
  if (stepNum === null) { return null; }
  return { stepNumber: stepNum, output };
}

/**
 * Parses a `step_lifecycle failed` SSE data payload.
 */
function parseStepFailed(
  event: Record<string, unknown>
): { stepNumber: number; error: string; stepName?: string } | null {
  if (
    event.type !== 'event' ||
    event.eventName !== 'step_lifecycle' ||
    event.eventStatus !== 'failed'
  ) {
    return null;
  }
  const errorStr = typeof event.error === 'string' ? event.error : '';
  const resultObj =
    typeof event.result === 'object' && event.result !== null
      ? (event.result as Record<string, unknown>)
      : null;
  const resultError = resultObj && typeof resultObj.error === 'string' ? resultObj.error : null;
  const error = errorStr || resultError || 'Step failed';
  const stepObj =
    typeof event.step === 'object' && event.step !== null
      ? (event.step as Record<string, unknown>)
      : null;
  let stepNum: number | null = null;
  if (stepObj) {
    if (typeof stepObj.step_number === 'number') {
      stepNum = stepObj.step_number;
    } else if (typeof stepObj.step_number === 'string') {
      const m = String(stepObj.step_number).match(/\d+/);
      if (m) { stepNum = parseInt(m[0], 10); }
    }
  }
  const stepName = stepObj && typeof stepObj.name === 'string' ? stepObj.name : undefined;
  if (stepNum === null) { return null; }
  return { stepNumber: stepNum, error, stepName };
}

/**
 * Parses a `step_lifecycle skipped` SSE data payload.
 */
function parseStepSkipped(
  event: Record<string, unknown>
): { stepNumber: number; stepName?: string } | null {
  if (
    event.type !== 'event' ||
    event.eventName !== 'step_lifecycle' ||
    event.eventStatus !== 'skipped'
  ) {
    return null;
  }
  const stepObj =
    typeof event.step === 'object' && event.step !== null
      ? (event.step as Record<string, unknown>)
      : null;
  let stepNum: number | null = null;
  if (stepObj) {
    if (typeof stepObj.step_number === 'number') {
      stepNum = stepObj.step_number;
    } else if (typeof stepObj.step_number === 'string') {
      const m = String(stepObj.step_number).match(/\d+/);
      if (m) { stepNum = parseInt(m[0], 10); }
    }
  }
  const stepName = stepObj && typeof stepObj.name === 'string' ? stepObj.name : undefined;
  if (stepNum === null) { return null; }
  return { stepNumber: stepNum, stepName };
}

/**
 * Opens `POST /v1/execute/stream` for the given workflow and fires step callbacks
 * as SSE events arrive.  Returns an AbortController so the caller can cancel.
 *
 * The returned controller's signal is also wired to close the stream when the
 * journey reaches a terminal state (`journey_run_completed`, `execution_failed`).
 *
 * @param backendUrl - Base URL of the Integration Hub (no trailing slash)
 * @param workflowId - Temporal workflow ID to subscribe to
 * @param callbacks  - Step lifecycle callbacks forwarded to the board/host layer
 * @returns AbortController — call `.abort()` to cancel the subscription
 */
export function subscribeToExecutionStream(
  backendUrl: string,
  workflowId: string,
  callbacks: ExecutionStreamCallbacks
): AbortController {
  const controller = new AbortController();
  const { signal } = controller;

  void (async () => {
    try {
      const resp = await hubFetch(`${backendUrl}/v1/execute/stream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ workflow_id: workflowId }),
        signal,
      });

      if (!resp.ok || !resp.body) {
        console.warn(
          `[Construct] ExecutionStreamSubscriber: HTTP ${resp.status} for workflow ${workflowId}`
        );
        callbacks.onDone?.();
        return;
      }

      const reader = resp.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';

      const handleLine = (line: string): void => {
        const trimmed = line.trim();
        if (!trimmed.startsWith('data: ')) { return; }
        const raw = trimmed.slice(6);
        if (raw === '[DONE]') { return; }

        let event: Record<string, unknown>;
        try {
          event = JSON.parse(raw) as Record<string, unknown>;
        } catch {
          return;
        }

        const started = parseStepStarted(event);
        if (started) {
          callbacks.onStepStarted?.(started.stepNumber, started.stepName);
          return;
        }
        const completed = parseStepCompleted(event);
        if (completed) {
          callbacks.onStepCompleted?.(completed.stepNumber, completed.output);
          return;
        }
        const failed = parseStepFailed(event);
        if (failed) {
          callbacks.onStepFailed?.(failed.stepNumber, failed.error, failed.stepName);
          return;
        }
        const skipped = parseStepSkipped(event);
        if (skipped) {
          callbacks.onStepSkipped?.(skipped.stepNumber, skipped.stepName);
          return;
        }

        // Forward agent_activity and journey_lifecycle events so the chat
        // thinking block stays in sync ("Executing Step X" labels, phase status).
        if (event.type === 'event') {
          const eName = typeof event.eventName === 'string' ? event.eventName : '';
          const eStatus = typeof event.eventStatus === 'string' ? event.eventStatus : '';
          const eMessage = typeof event.eventMessage === 'string' ? event.eventMessage : '';
          const eData =
            typeof event.data === 'object' && event.data !== null
              ? (event.data as Record<string, unknown>)
              : {};

          if (eName === 'agent_activity') {
            callbacks.onAgentActivity?.(eStatus, eMessage, eData);
            return;
          }

          if (eName === 'journey_lifecycle') {
            callbacks.onJourneyLifecycle?.(eStatus, eMessage, eData);
            // Also stop listening on terminal status.
            if (eStatus === 'journey_run_completed' || eStatus === 'execution_failed') {
              controller.abort();
            }
            return;
          }
        }
      };

      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) { break; }
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split('\n');
          buffer = lines.pop() ?? '';
          for (const line of lines) {
            handleLine(line);
          }
        }
        if (buffer) { handleLine(buffer); }
      } finally {
        reader.releaseLock();
      }
    } catch (err) {
      if ((err as { name?: string }).name !== 'AbortError') {
        console.warn(`[Construct] ExecutionStreamSubscriber error for ${workflowId}:`, err);
      }
    } finally {
      callbacks.onDone?.();
    }
  })();

  return controller;
}
