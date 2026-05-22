/**
 * Shared chat webview message handler.
 *
 * Encapsulates message parsing and dispatch logic for ChatViewProvider (sidebar).
 *
 * @module views/chat/chat-message-handler
 */

import type { parseElicitationAction } from '../../services/chat/utils';

type ElicitationAction = ReturnType<typeof parseElicitationAction>;
type ElicitationContent = Record<string, string | number | boolean | string[]>;

/** Chat interaction mode sent by the webview toggle. */
export type ChatMode = 'ask' | 'agent';

/** Small in-memory file attachment carried alongside a prompt. */
export interface ChatFileAttachment {
  filename: string;
  contentType: string;
  content: string;
  /** S3 key returned by ASL after a successful upload (Phase 2). Undefined on fallback. */
  s3Key?: string;
  /** S3 bucket name returned by ASL (Phase 2). Undefined on fallback. */
  s3Bucket?: string;
}

/** Callbacks for handling parsed chat webview messages. */
export interface ChatMessageTarget {
  onReady(): void;
  onSendPrompt(text: string, model: string, mode?: ChatMode, attachment?: ChatFileAttachment): void;
  onElicitationResponse(
    requestId: string,
    action: ElicitationAction,
    content?: ElicitationContent
  ): void;
  onNewChat?(): void;
  onSwitchSession?(sessionId: string): void;
  onCloseSession?(sessionId: string): void;
  onGatherAgentContext?(): void;
  onCancelTurn?(): void;
  onRequestIhModels?(): void;
  onModelSelected?(model: string): void;
  /** Webview requests a Keycloak token refresh (user clicked "Stay Signed In"). */
  onRefreshSession?(): void;
  /** Webview requests sign-out triggered by idle countdown expiry. */
  onIdleSignOut?(): void;
  /** Webview user clicked "Yes, Generate PPT" — host calls BFF and posts pptReady/pptError. */
  onGeneratePpt?(chatId: string): void;
  /** Webview user clicked "Download PPT" — host downloads file to slide-deck folder. */
  onDownloadPpt?(presignedUrl: string, chatId: string): void;
  /** Webview user clicked "Browse for folder" in the inline folder picker card. */
  onPickWorkspaceFolder?(): void;
}

/**
 * Parses and dispatches a raw webview message to the appropriate target callback.
 *
 * Handles type validation, string coercion, and elicitation action parsing.
 * Providers only need to implement the callbacks they support.
 * Ignores messages that lack a `type` field or have invalid structure.
 *
 * @param msg - Raw message from webview.onDidReceiveMessage
 * @param target - Callback target that handles each parsed message type
 * @param parseAction - Parses a raw elicitation action string into a typed union
 */
type ChatMessageDispatchHandler = (
  message: Record<string, unknown>,
  target: ChatMessageTarget,
  parseAction: typeof parseElicitationAction
) => void;

function stringField(msg: Record<string, unknown>, key: string): string {
  return typeof msg[key] === 'string' ? (msg[key] as string) : '';
}

const CHAT_MESSAGE_HANDLERS: Record<string, ChatMessageDispatchHandler> = {
  ready: (_, target) => target.onReady(),
  sendPrompt: (msg, target) => {
    const rawMode = stringField(msg, 'mode');
    const mode: ChatMode | undefined =
      rawMode === 'ask' || rawMode === 'agent' ? rawMode : undefined;
    const rawAttachment = msg.attachment;
    const attachment: ChatFileAttachment | undefined =
      typeof rawAttachment === 'object' &&
      rawAttachment !== null &&
      typeof (rawAttachment as Record<string, unknown>).filename === 'string' &&
      typeof (rawAttachment as Record<string, unknown>).content === 'string'
        ? (rawAttachment as ChatFileAttachment)
        : undefined;
    target.onSendPrompt(stringField(msg, 'text'), stringField(msg, 'model'), mode, attachment);
  },
  newChat: (_, target) => target.onNewChat?.(),
  switchSession: (msg, target) => {
    const id = stringField(msg, 'sessionId');
    if (id) {
      target.onSwitchSession?.(id);
    }
  },
  closeSession: (msg, target) => {
    const id = stringField(msg, 'sessionId');
    if (id) {
      target.onCloseSession?.(id);
    }
  },
  elicitationResponse: (msg, target, parseAction) => {
    const requestId = stringField(msg, 'requestId');
    const action = parseAction(msg.action);
    const content = msg.content as ElicitationContent | undefined;
    target.onElicitationResponse(requestId, action, content);
  },
  gatherAgentContext: (_, target) => target.onGatherAgentContext?.(),
  cancelTurn: (_, target) => target.onCancelTurn?.(),
  requestIhModels: (_, target) => target.onRequestIhModels?.(),
  modelSelected: (msg, target) => {
    const model = stringField(msg, 'model');
    if (model) {
      target.onModelSelected?.(model);
    }
  },
  refreshSession: (_, target) => target.onRefreshSession?.(),
  idleSignOut: (_, target) => target.onIdleSignOut?.(),
  generatePpt: (msg, target) => {
    const chatId = stringField(msg, 'chatId');
    if (chatId) {
      target.onGeneratePpt?.(chatId);
    }
  },
  downloadPpt: (msg, target) => {
    const presignedUrl = stringField(msg, 'presignedUrl');
    const chatId = stringField(msg, 'chatId');
    if (presignedUrl) {
      target.onDownloadPpt?.(presignedUrl, chatId);
    }
  },
  pickWorkspaceFolder: (_, target) => target.onPickWorkspaceFolder?.(),
};

export function dispatchChatMessage(
  msg: unknown,
  target: ChatMessageTarget,
  parseAction: typeof parseElicitationAction
): void {
  if (typeof msg !== 'object' || msg === null || !('type' in msg)) {
    return;
  }
  const message = msg as Record<string, unknown>;
  CHAT_MESSAGE_HANDLERS[message.type as string]?.(message, target, parseAction);
}
