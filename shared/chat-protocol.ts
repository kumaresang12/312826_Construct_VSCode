/**
 * Extension-host-to-webview message protocol for the chat panel.
 *
 * Canonical definition — both sides import from here to stay in sync.
 * All message types use a discriminated union on the `type` field.
 *
 * @module shared/chat-protocol
 */

import type { ElicitationSchema } from './elicitation';
import type { JourneyActionMeta } from './journey-actions';

/**
 * Sentinel workflowId written into placeholder boards while the AI is generating.
 * The board webview checks for this value to show the OrbitLoader animation.
 * Shared here so both sides have a compiler-enforced contract.
 */
export const LOADING_BOARD_WORKFLOW_ID = '__loading__' as const;

export interface ResumeToolState {
  name: string;
  status: 'pending' | 'running' | 'done' | 'failed';
  input?: Record<string, unknown>;
  result?: string;
  progress?: number;
  total?: number;
  startedAt?: number;
  endedAt?: number;
}

export interface ResumeTurnSnapshot {
  sessionId: string;
  turnId: string;
  startedAt: number;
  thinkingText: string;
  assistantText: string;
  tools: ResumeToolState[];
  streaming: boolean;
  /** When true the webview suppresses the THINKING header for this turn.
   * Used by silent background turns (sign-in flow) that should render
   * their output directly without showing the thinking spinner. */
  suppressThinking?: boolean;
}

/**
 * Small in-memory file attachment sent alongside a chat prompt.
 * Only plain-text files are supported. Maximum ~4 KB of decoded content.
 */
export interface ChatFileAttachment {
  filename: string;
  contentType: string;
  content: string;
}

/**
 * Messages sent from the extension host to the chat webview.
 * Discriminated union on the `type` field; the webview handler switches on it.
 */
export type ChatWebviewMessage =
  | { type: 'thinking' }
  | { type: 'thinkingDelta'; text: string }
  | { type: 'textDelta'; text: string }
  | { type: 'toolStart'; name: string }
  | { type: 'toolUse'; name: string; input: Record<string, unknown> }
  | { type: 'toolRunning'; name: string }
  | { type: 'toolDone'; name: string }
  | { type: 'toolFailed'; name: string; error: string }
  | { type: 'toolResult'; name: string; result?: string }
  | { type: 'toolProgress'; name: string; progress: number; total?: number }
  | { type: 'messageDone' }
  | { type: 'error'; message: string }
  | ({ type: 'journeyAction' } & JourneyActionMeta)
  | { type: 'sessionCreated'; sessionId: string; name: string }
  | { type: 'sessionSwitched'; sessionId: string }
  | { type: 'sessionClosed'; sessionId: string; newActiveSessionId?: string }
  | {
      type: 'elicitation';
      requestId: string;
      message: string;
      schema: ElicitationSchema;
      variant?: 'form' | 'buttons';
    }
  | { type: 'dismissElicitations' }
  | { type: 'workflowStageChanged'; stage: string }
  | { type: 'init'; sessionId: string; displayTitle: string; entries: unknown[] }
  | { type: 'persistState'; state: unknown }
  | { type: 'resumeTurn'; snapshot: ResumeTurnSnapshot }
  | { type: 'model'; model: string }
  | { type: 'availableModels'; models: { id: string; label: string }[] }
  | { type: 'agentContextResult'; context: string }
  /** IH v3: agent_activity lifecycle event (Thinking → Planning → Awaiting Review → Executing → Complete). */
  | {
      type: 'journeyLifecycle';
      eventStatus: string;
      eventMessage: string;
      data: Record<string, unknown>;
    }
  /** IH v3: execution payload ready — matched steps + agents available to execute. */
  | {
      type: 'executionPayloadReady';
      workflowId: string;
      executionPayload: Record<string, unknown>;
      /** 1-based plan version from the backend (present when backend supports versioning). */
      planVersion?: number;
      /** Total plan versions saved for this workflow so far. */
      planVersionCount?: number;
    }
  /** IH context_gathering — form with question/options for the user to answer in chat. */
  | {
      type: 'contextGathering';
      fields: Array<{
        name: string;
        fieldType: string;
        label: string;
        options: Array<{ value: string; label: string }>;
      }>;
    }
  /** Sent when no valid token exists — webview should show the sign-in welcome screen. */
  | { type: 'authRequired' }
  /** Sent after a successful idle-session refresh — webview should dismiss the warning modal. */
  | { type: 'sessionRefreshed' }
  /** Executor step started — used to update live activity label during execution. */
  | { type: 'stepStarted'; stepNumber: number; stepName?: string }
  /** Backend blocked execution because unmapped steps exist. */
  | { type: 'executionBlocked'; unmappedSteps: string[]; message: string }
  /** Backend blocked execution because adaptive agents are designated as primary for those steps. */
  | { type: 'adaptiveAgentBlocked'; adaptiveSteps: string[]; adaptiveStepCount: number; workflowId: string; executionPayload: Record<string, unknown>; message: string }
  /** PPT generation in progress — webview should show a spinner. */
  | { type: 'pptGenerating'; chatId: string }
  /** PPT generation succeeded — presignedUrl is ready to download. */
  | { type: 'pptReady'; presignedUrl: string; chatId: string }
  /** PPT generation failed — show error message to user. */
  | { type: 'pptError'; message: string }
  /** File upload to S3 has started — webview should show spinner on the attachment chip. */
  | { type: 'fileUploading' }
  /** File upload to S3 finished (success or fallback) — webview clears the spinner. */
  | { type: 'fileUploadDone' }
  /** Sent when a client engagement is bound to this project — webview shows the name in the toolbar. */
  | { type: 'clientName'; name: string }
  /**
   * Prompts the user to select a codebase folder from within the chat panel.
   * Renders an inline card with a "Browse for folder…" button that triggers
   * VS Code's native folder picker when clicked.
   */
  | { type: 'folderPickerPrompt'; defaultPath?: string }
  /**
   * Sent on extension restart when a Temporal execution is still running.
   * Locks the chat input (sets streaming = true) so the user cannot type
   * while the resumed execution is in progress.
   */
  | { type: 'executionRunning' }
  /** Adaptive agent notification — informational banner about adaptive agents. */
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
    };
