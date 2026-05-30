/**
 * Chat webview type definitions.
 *
 * @module webview/chat/types
 */

export type { ChatWebviewMessage as IncomingMessage } from '../../shared/chat-protocol';
export type { ElicitationSchema } from '../../shared/elicitation';
export type { JourneyActionMeta as JourneyActionVariant } from '../../shared/journey-actions';
import type { ChatWebviewMessage as IncomingMessage } from '../../shared/chat-protocol';
import type { ElicitationSchema } from '../../shared/elicitation';
import type { JourneyActionMeta as JourneyActionVariant } from '../../shared/journey-actions';

/** Value types supported by elicitation form fields. */
export type ElicitationFieldValue = string | number | boolean | string[];

/** Chat entry without id — used when appending new entries. */
export type ChatEntryWithoutId =
  | { type: 'user'; content: string; attachmentFilename?: string }
  | { type: 'assistant'; content: string }
  | {
      type: 'tool';
      name: string;
      status: 'pending' | 'running' | 'done' | 'failed';
      input?: Record<string, unknown>;
      result?: string;
      progress?: number;
      total?: number;
      startedAt?: number;
      endedAt?: number;
    }
  | {
      type: 'thinking';
      content: string;
      status: 'streaming' | 'done';
      startedAt?: number;
      endedAt?: number;
    }
  | { type: 'error'; message: string }
  | ({ type: 'journeyAction' } & JourneyActionVariant)
  | {
      type: 'elicitation';
      requestId: string;
      message: string;
      schema: ElicitationSchema;
      status: 'pending' | 'submitted';
      submittedAction?: 'accept' | 'decline' | 'cancel';
      submittedContent?: Record<string, unknown>;
      variant?: 'form' | 'buttons';
      selectedLabel?: string;
    }
  /** IH v3: journey lifecycle progress (Thinking / Planning / Awaiting Review / Executing / Complete). */
  | {
      type: 'journeyLifecycle';
      eventStatus: string;
      eventMessage: string;
      data: Record<string, unknown>;
    }
  /** IH v3: execution payload ready — supplied step+agent plan from IH. */
  | {
      type: 'executionPayloadReady';
      workflowId: string;
      executionPayload: Record<string, unknown>;
    }
  /** IH context_gathering \u2014 interactive form card; user picks option, sends as next message. */
  | {
      type: 'contextGathering';
      fields: Array<{
        name: string;
        fieldType: string;
        label: string;
        options: Array<{ value: string; label: string }>;
      }>;
      answered?: boolean;
    }
  /** PPT generation complete — host calls BFF and returns presigned URL. */
  | { type: 'pptReady'; presignedUrl: string; chatId: string }
  /** PPT generation failed. */
  | { type: 'pptError'; message: string }
  /** Adaptive agent notification — informational banner. */
  | {
      type: 'adaptiveAgentNotification';
      eventMessage: string;
      workflowId: string;
      adaptiveAgentSteps: Array<{ stepNumber: string; stepName: string }>;
    };

/** Chat entry with unique id for rendering. */
export type ChatEntry = ChatEntryWithoutId & { id: string };

/** Tool entry extracted from ChatEntry. */
export type ToolEntry = Extract<ChatEntry, { type: 'tool' }>;

/** Journey action message from extension host. */
export type JourneyActionMsg = Extract<IncomingMessage, { type: 'journeyAction' }>;

/** Base shape for journey action chat entries. */
export type JourneyActionBase = { id: string; type: 'journeyAction' };

/** Props for JourneyActionCard — same shape as JourneyActionVariant. */
export type JourneyActionCardProps = JourneyActionVariant;

/** Session tab with entries. */
export interface SessionTab {
  id: string;
  name: string;
  entries: ChatEntry[];
}

/** Persisted chat state across sessions. */
export interface PersistedState {
  tabs: SessionTab[];
  activeSessionId: string | null;
  entryCounter: number;
}

/**
 * Summarizes tool input for display in the tool block header.
 * Returns a short string (e.g. file path) or undefined if no summary applies.
 */
export type ToolSummarizer = (input: Record<string, unknown>) => string | undefined;

/** JSON Schema shape for elicitation form field definitions (type, enum, etc.). */
export type FieldSchema = Record<string, unknown>;

/** Select/dropdown option for elicitation forms. */
export interface SelectOption {
  value: string;
  label: string;
}
