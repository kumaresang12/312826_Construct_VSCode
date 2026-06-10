/**
 * Coordinates chat sessions and elicitation for the chat view.
 * Owns session lifecycle, elicitation state, and turn execution.
 * Keeps view providers thin by separating session/elicitation logic from webview lifecycle.
 *
 * @module services/chat/session-coordinator
 */

import type { ElicitResult } from '@modelcontextprotocol/sdk/types.js';
import * as vscode from 'vscode';
import type { ResumeTurnSnapshot } from '../../../shared/chat-protocol';
import { createSession } from '../../chat/session';
import type { Session } from '../../chat/types';
import { type JourneyActionMeta, ACTION_TOOL_MAP } from '../../journey/types';
import type { ElicitationRequestParams } from '../../tools/types';
import type { ChatMode } from '../../views/chat/chat-message-handler';
import type { ChatFileAttachment } from '../../views/chat/chat-message-handler';
import type { ConversationMetadata } from './conversation-schema';
import { ConversationStore } from './conversation-store';
import { ElicitationCoordinator } from './elicitation';
import type { ChatWebviewMessage } from './messages';
import type { TurnOrchestratorDeps } from './turn-orchestrator';
import { executeChatTurn } from './turn-orchestrator';
import {
    ACTIVE_SESSION_DESCRIPTION,
    DEFAULT_PANEL_TITLE,
    formatRelativeTime,
    formatShortDateTime,
    getShortId,
    truncateForTitle,
} from './utils';
import { detectVersionIntent } from './version-intent';
/**
 * Dependencies for the session coordinator.
 * Extends turn orchestrator deps with webview messaging.
 */
export interface ChatSessionCoordinatorDeps extends TurnOrchestratorDeps {
  /** Sends a message to the chat webview. */
  post: (msg: ChatWebviewMessage) => void;
  /** Optional callback to reveal the view before elicitation (e.g. when MCP requests input). */
  showView?: () => void;
  /** Conversation store for persistence. */
  conversationStore?: ConversationStore;
  /** Current model ID for new sessions. */
  currentModel?: string;
}

/**
 * Item for the session picker QuickPick.
 * Used when the user switches between multiple chat sessions.
 */
export interface SessionPickerItem {
  /** Display label (e.g. session title or "New Chat"). */
  label: string;
  /** Optional description (e.g. "active" for the current session). */
  description?: string;
  /** Session ID for the switch command. */
  sessionId: string;
}

/**
 * Manages chat sessions, elicitation, and turn execution.
 * Decoupled from webview lifecycle; the view provider wires post and showView.
 */
export class ChatSessionCoordinator {
  private readonly sessions = new Map<string, Session>();
  private readonly elicitations = new Map<string, ElicitationCoordinator>();
  private readonly sessionMetadata = new Map<string, ConversationMetadata>();
  /** Tracks the active workflow state (workflowId + plan version) per session. */
  private readonly sessionWorkflowState = new Map<string, {
    workflowId: string;
    planVersion: number;
    planVersionCount: number;
  }>();
  private activeSessionId: string | undefined;
  private currentExecutingSessionId: string | undefined;
  private inProgressTurn: ResumeTurnSnapshot | undefined;
  private turnAbort: AbortController | undefined;
  private persisting = false;
  /**
   * Journey actions submitted while a turn was already streaming. Starting a
   * second concurrent turn races on shared turn state (inProgressTurn/turnAbort)
   * and can drop the request, so such actions are queued here and flushed one at
   * a time as each turn completes. Primary case: the adaptive-agent remap, which
   * is dispatched from inside the deploy turn's SSE handler.
   */
  private queuedJourneyActions: Array<{
    meta: JourneyActionMeta;
    prompt: string;
    attachment?: ChatFileAttachment;
  }> = [];

  constructor(private readonly deps: ChatSessionCoordinatorDeps) {}

  /**
   * Initializes the coordinator by loading persisted sessions from disk.
   * This must be called before handleWebviewReady if store is available.
   */
  async initializeFromDisk(): Promise<void> {
    if (!this.deps.conversationStore) {
      return;
    }
    try {
      const results = await this.deps.conversationStore.loadAllSessions();
      for (const result of results) {
        // Store metadata for picker
        this.sessionMetadata.set(result.metadata.id, result.metadata);

        if (result.issues.length > 0) {
          try {
            await this.deps.conversationStore.repairSession(result.metadata.id);
          } catch (e) {
            console.error(`Failed to repair session ${result.metadata.id}:`, e);
          }
        }
        // Reconstruct Session object from loaded data
        const session: Session = {
          id: result.metadata.id,
          messages: result.messages,
          displayTitle: result.metadata.displayTitle,
        };
        const elicitation = new ElicitationCoordinator();
        this.sessions.set(session.id, session);
        this.elicitations.set(session.id, elicitation);
        if (!this.activeSessionId) {
          this.activeSessionId = session.id;
        }
      }
    } catch (e) {
      console.error('Failed to load persisted sessions:', e);
    }
  }

  /** Returns the active session ID. */
  getActiveSessionId(): string | undefined {
    return this.activeSessionId;
  }

  /** Returns the session ID currently executing a turn. */
  getCurrentExecutingSessionId(): string | undefined {
    return this.currentExecutingSessionId;
  }

  /** Returns sessions for picker UI (label, description, sessionId) sorted by most recently updated. */
  getSessionsForPicker(): SessionPickerItem[] {
    // Sort metadata by updatedAt descending (most recent first)
    const sorted = [...this.sessionMetadata.values()].sort(
      (a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime()
    );

    return sorted.map((metadata) => {
      const isActive = metadata.id === this.activeSessionId;
      const shortId = getShortId(metadata.id);
      const createdStr = formatShortDateTime(metadata.createdAt);
      const updatedStr = formatRelativeTime(metadata.updatedAt);

      // Label: chat-id | created: YYYY-MM-DD HH:MM
      const label = `${shortId} | created: ${createdStr}`;

      // Description: "active" if current session, otherwise "updated: Xh ago" or similar
      const description = isActive ? ACTIVE_SESSION_DESCRIPTION : `updated: ${updatedStr}`;

      return {
        label,
        description,
        sessionId: metadata.id,
      };
    });
  }

  /** Creates a new session and returns its ID. */
  newSession(): string {
    const session = createSession();
    const elicitation = new ElicitationCoordinator();
    this.sessions.set(session.id, session);
    this.elicitations.set(session.id, elicitation);
    this.activeSessionId = session.id;

    // Save metadata to disk and memory
    if (this.deps.conversationStore) {
      const metadata: ConversationMetadata = {
        id: session.id,
        displayTitle: session.displayTitle ?? DEFAULT_PANEL_TITLE,
        model: this.deps.currentModel ?? 'claude-3-5-sonnet',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        messageCount: 0,
        journeyIds: [],
      };
      this.sessionMetadata.set(session.id, metadata);
      void this.deps.conversationStore.saveMetadata(session.id, metadata).catch((e) => {
        console.error('Failed to save session metadata:', e);
      });
    }

    this.deps.post({
      type: 'sessionCreated',
      sessionId: session.id,
      name: DEFAULT_PANEL_TITLE,
    });
    return session.id;
  }

  /** Switches the active session. No-op if session does not exist. */
  switchSession(sessionId: string): void {
    if (!this.sessions.has(sessionId)) {
      return;
    }
    this.activeSessionId = sessionId;
    this.deps.post({ type: 'sessionSwitched', sessionId });
  }

  /** Closes a session. Returns the new active session ID if the closed one was active. */
  closeSession(sessionId: string): string | undefined {
    const session = this.sessions.get(sessionId);
    const existingMetadata = this.sessionMetadata.get(sessionId);
    this.sessions.delete(sessionId);
    this.elicitations.delete(sessionId);
    this.sessionWorkflowState.delete(sessionId);

    // Mark as closed on disk but keep data (indefinite retention)
    if (session && this.deps.conversationStore) {
      const metadata: ConversationMetadata = {
        ...(existingMetadata || {}),
        id: session.id,
        displayTitle: session.displayTitle ?? DEFAULT_PANEL_TITLE,
        model: this.deps.currentModel ?? 'claude-3-5-sonnet',
        updatedAt: new Date().toISOString(),
        messageCount: session.messages.length,
        closed: true,
      } as ConversationMetadata;
      this.sessionMetadata.set(sessionId, metadata);
      void this.deps.conversationStore.saveMetadata(sessionId, metadata).catch((e) => {
        console.error('Failed to save closed session metadata:', e);
      });
    }

    let newActiveId: string | undefined;
    if (this.activeSessionId === sessionId) {
      const remaining = [...this.sessions.keys()];
      if (remaining.length > 0) {
        newActiveId = remaining[remaining.length - 1]!;
        this.activeSessionId = newActiveId;
      } else {
        const freshId = this.newSession();
        newActiveId = freshId;
      }
    }

    this.deps.post({
      type: 'sessionClosed',
      sessionId,
      newActiveSessionId: newActiveId,
    });
    return newActiveId;
  }

  /** Handles webview "ready" — creates first session or re-sends existing sessions. */
  handleWebviewReady(): void {
    if (this.sessions.size === 0) {
      this.newSession();
    } else {
      for (const session of this.sessions.values()) {
        this.deps.post({
          type: 'sessionCreated',
          sessionId: session.id,
          name: session.displayTitle ?? DEFAULT_PANEL_TITLE,
        });
      }
      if (this.activeSessionId) {
        this.deps.post({ type: 'sessionSwitched', sessionId: this.activeSessionId });
      }
    }
    this.postResumeTurnSnapshot();
  }

  private postResumeTurnSnapshot(): void {
    if (!this.inProgressTurn || !this.inProgressTurn.streaming) {
      return;
    }
    this.deps.post({ type: 'resumeTurn', snapshot: this.inProgressTurn });
  }

  /** Handles a prompt from the user. No-op if no active session. */
  async handlePrompt(
    text: string,
    allowedTools?: readonly string[],
    mode?: ChatMode,
    attachment?: ChatFileAttachment
  ): Promise<void> {
    const session = this.activeSessionId ? this.sessions.get(this.activeSessionId) : undefined;
    if (!session) {
      return;
    }
    this.cancelPendingElicitations(session.id);
    this.inProgressTurn = {
      sessionId: session.id,
      turnId: `${session.id}-${Date.now().toString(36)}`,
      startedAt: Date.now(),
      thinkingText: '',
      assistantText: '',
      tools: [],
      streaming: true,
    };
    this.currentExecutingSessionId = session.id;
    this.turnAbort = new AbortController();
    try {
      await this.doHandlePrompt(session, text, allowedTools, this.turnAbort.signal, mode, attachment);
    } finally {
      this.currentExecutingSessionId = undefined;
      this.turnAbort = undefined;
      this.inProgressTurn = undefined;
      // Now idle — send any journey action queued while this turn was streaming.
      this.flushQueuedJourneyActions();
    }
  }

  /**
   * Fires a silent turn to IH without adding a user message to the real session
   * history. Used for the sign-in flow so IH generates a welcome + context
   * gathering form without the user having typed anything.
   *
   * Uses a throwaway session so the real session remains empty and clean.
   * Passes allowedTools=[] (control-action path) so no extension system prompt
   * is prepended — IH injects its own skill file for the chosen model.
   */
  async handleSilentTurn(text: string, mode?: ChatMode): Promise<void> {
    const session = this.activeSessionId ? this.sessions.get(this.activeSessionId) : undefined;
    if (!session) {
      return;
    }
    this.inProgressTurn = {
      sessionId: session.id,
      turnId: `${session.id}-${Date.now().toString(36)}`,
      startedAt: Date.now(),
      thinkingText: '',
      assistantText: '',
      tools: [],
      streaming: true,
      suppressThinking: true,
    };
    this.currentExecutingSessionId = session.id;
    this.turnAbort = new AbortController();
    // Tell the webview which session is now streaming so textDelta events
    // are routed to the active session rather than being silently dropped.
    // suppressThinking hides the THINKING header for this background turn.
    this.deps.post({ type: 'resumeTurn', snapshot: this.inProgressTurn });
    // Throwaway session keeps real session history clean.
    const silentSession = createSession();
    try {
      await executeChatTurn(
        this.deps,
        silentSession,
        text,
        (msg) => this.postWithTurnTracking(msg),
        () => {},          // no persistence for silent turns
        [],                // control-action: no tools, no extension system prompt
        this.turnAbort.signal,
        undefined,
        mode
      );
    } finally {
      this.currentExecutingSessionId = undefined;
      this.turnAbort = undefined;
      this.inProgressTurn = undefined;
    }
  }

  private async doHandlePrompt(
    session: Session,
    text: string,
    allowedTools?: readonly string[],
    signal?: AbortSignal,
    mode?: ChatMode,
    attachment?: ChatFileAttachment
  ): Promise<void> {
    if (!session.displayTitle) {
      session.displayTitle = truncateForTitle(text);
    }

    // Decorate onExecutionPayloadReady to capture workflow state per session so
    // version-intent detection (Phase 4) can inject target_plan_version.
    const decoratedDeps: TurnOrchestratorDeps = {
      ...this.deps,
      onExecutionPayloadReady: async (workflowId, payload, planVersion, planVersionCount) => {
        this.sessionWorkflowState.set(session.id, {
          workflowId,
          planVersion: planVersion ?? 1,
          planVersionCount: planVersionCount ?? 1,
        });
        await this.deps.onExecutionPayloadReady?.(workflowId, payload, planVersion, planVersionCount);
      },
    };

    // Detect version intent (e.g. "execute v1", "run the previous one") and
    // build an extraBody override so the backend runs the requested historical
    // plan version instead of the latest.
    const wfState = this.sessionWorkflowState.get(session.id);
    const versionIntent = detectVersionIntent(text, wfState?.workflowId, wfState?.planVersion);

    const extraBodyOverride: Record<string, unknown> | undefined =
      versionIntent || attachment
        ? {
            ...(versionIntent
              ? { workflow_id: versionIntent.workflowId, target_plan_version: versionIntent.targetPlanVersion }
              : {}),
            ...(attachment
              ? attachment.s3Key
                ? {
                    file_attachment: {
                      filename: attachment.filename,
                      content_type: attachment.contentType,
                      s3_key: attachment.s3Key,
                      s3_bucket: attachment.s3Bucket,
                    },
                  }
                : attachment.content
                ? {
                    // S3 upload failed or was skipped — send inline content so IH
                    // can still process the file via the inline fallback path.
                    file_attachment: {
                      filename: attachment.filename,
                      content_type: attachment.contentType,
                      content: attachment.content,
                    },
                  }
                : {} // No s3Key and no content — omit entirely
              : {}),
          }
        : undefined;
    if (versionIntent) {
      console.log(
        `[Construct] Version intent detected: target_plan_version=${versionIntent.targetPlanVersion} workflow_id=${versionIntent.workflowId}`
      );
    }

    await executeChatTurn(
      decoratedDeps,
      session,
      text,
      (msg) => this.postWithTurnTracking(msg),
      () => {
        this.deps.post({
          type: 'persistState',
          state: {
            sessionId: session.id,
            displayTitle: session.displayTitle ?? DEFAULT_PANEL_TITLE,
            messages: session.messages,
          },
        });
        // Persist turn to disk after completion
        void this.persistSessionToDisk(session);
      },
      allowedTools,
      signal,
      extraBodyOverride,
      mode
    );
  }

  private postWithTurnTracking(msg: ChatWebviewMessage): void {
    this.updateInProgressTurn(msg);
    this.deps.post(msg);
  }

  private updateInProgressTurn(msg: ChatWebviewMessage): void {
    const snapshot = this.inProgressTurn;
    if (!snapshot) {
      return;
    }

    switch (msg.type) {
      case 'thinkingDelta':
        snapshot.thinkingText += msg.text;
        break;
      case 'textDelta':
        snapshot.assistantText += msg.text;
        break;
      case 'toolStart':
        snapshot.tools.push({
          name: msg.name,
          status: 'pending',
          startedAt: Date.now(),
        });
        break;
      case 'toolUse': {
        const tool = this.findOldestTool(snapshot, msg.name, ['pending']);
        if (tool) {
          tool.input = msg.input;
        }
        break;
      }
      case 'toolRunning': {
        const tool = this.findOldestTool(snapshot, msg.name, ['pending']);
        if (tool) {
          tool.status = 'running';
          if (!tool.startedAt) {
            tool.startedAt = Date.now();
          }
        }
        break;
      }
      case 'toolProgress': {
        const tool = this.findOldestTool(snapshot, msg.name, ['running']);
        if (tool) {
          tool.progress = msg.progress;
          tool.total = msg.total;
        }
        break;
      }
      case 'toolResult': {
        const tool = this.findOldestTool(snapshot, msg.name, ['running', 'pending', 'done']);
        if (tool) {
          tool.result = msg.result;
        }
        break;
      }
      case 'toolDone': {
        const tool = this.findOldestTool(snapshot, msg.name, ['running', 'pending']);
        if (tool) {
          tool.status = 'done';
          tool.endedAt = Date.now();
        }
        break;
      }
      case 'toolFailed': {
        const tool = this.findOldestTool(snapshot, msg.name, ['running', 'pending']);
        if (tool) {
          tool.status = 'failed';
          tool.result = msg.error;
          tool.endedAt = Date.now();
        }
        break;
      }
      case 'messageDone':
      case 'error':
        snapshot.streaming = false;
        break;
      default:
        break;
    }
  }

  private findOldestTool(
    snapshot: ResumeTurnSnapshot,
    name: string,
    statuses: Array<'pending' | 'running' | 'done' | 'failed'>
  ): ResumeTurnSnapshot['tools'][number] | undefined {
    return snapshot.tools.find((tool) => tool.name === name && statuses.includes(tool.status));
  }

  /**
   * Persists a session to disk after turn completion.
   * @internal
   */
  private async persistSessionToDisk(session: Session): Promise<void> {
    if (!this.deps.conversationStore || this.persisting) {
      return;
    }
    this.persisting = true;
    try {
      await this.deps.conversationStore.appendMessages(session.id, session.messages, {
        model: this.deps.currentModel,
      });

      // Update metadata with current timestamp to reflect that session was just updated
      const metadata = this.sessionMetadata.get(session.id);
      if (metadata) {
        metadata.updatedAt = new Date().toISOString();
        metadata.messageCount = session.messages.length;
        this.sessionMetadata.set(session.id, metadata);
      }
    } catch (e) {
      console.error('Failed to persist session to disk:', e);
    } finally {
      this.persisting = false;
    }
  }

  /** Aborts the current turn and cancels any pending elicitations. */
  cancelTurn(): void {
    this.turnAbort?.abort();
    const sessionId = this.currentExecutingSessionId ?? this.activeSessionId;
    if (sessionId) {
      this.cancelPendingElicitations(sessionId);
    }
  }

  private cancelPendingElicitations(sessionId: string): void {
    const elicitation = this.elicitations.get(sessionId);
    if (elicitation) {
      elicitation.cancelAll();
      this.deps.post({ type: 'dismissElicitations' });
    }
  }

  /** Resolves an elicitation response from the webview. */
  resolveElicitation(
    requestId: string,
    action: 'accept' | 'decline' | 'cancel',
    content?: Record<string, string | number | boolean | string[]>
  ): void {
    for (const elicitation of this.elicitations.values()) {
      if (elicitation.has(requestId)) {
        elicitation.resolve(requestId, action, content);
        return;
      }
    }
  }

  /** Requests user input via elicitation form. */
  async requestElicitation(params: ElicitationRequestParams): Promise<ElicitResult> {
    this.deps.showView?.();
    const sessionId = this.currentExecutingSessionId ?? this.activeSessionId;
    const elicitation = sessionId ? this.elicitations.get(sessionId) : undefined;
    if (!elicitation) {
      return { action: 'cancel' };
    }
    const schema = params.requestedSchema ?? ElicitationCoordinator.fallbackSchema();
    return new Promise<ElicitResult>((resolve) => {
      const requestId = elicitation.register(resolve);
      this.deps.post({
        type: 'elicitation',
        requestId,
        message: params.message,
        schema,
        ...(params.variant ? { variant: params.variant } : {}),
      });
    });
  }

  /** Submits a journey action and prompt to the active session. */
  async submitJourneyAction(meta: JourneyActionMeta, prompt: string, attachment?: ChatFileAttachment): Promise<void> {
    this.deps.post({ type: 'journeyAction', ...meta });
    // If a turn is already streaming (e.g. the deploy turn that triggered an
    // adaptive-agent remap), don't start a concurrent turn — queue it and flush
    // when the active turn completes (see handlePrompt's finally).
    if (this.inProgressTurn) {
      this.queuedJourneyActions.push({ meta, prompt, attachment });
      return;
    }
    await this.handlePrompt(prompt, ACTION_TOOL_MAP[meta.action], undefined, attachment);
  }

  /** Dispatches the next queued journey action, if any, once the coordinator is idle. */
  private flushQueuedJourneyActions(): void {
    if (this.inProgressTurn) {
      return;
    }
    const next = this.queuedJourneyActions.shift();
    if (!next) {
      return;
    }
    void this.handlePrompt(
      next.prompt,
      ACTION_TOOL_MAP[next.meta.action],
      undefined,
      next.attachment
    );
  }

  /** Returns the display title for the active session. */
  getActiveDisplayTitle(): string {
    const session = this.activeSessionId ? this.sessions.get(this.activeSessionId) : undefined;
    return session?.displayTitle ?? DEFAULT_PANEL_TITLE;
  }

  /** Returns the number of sessions (for multi-session context). */
  getSessionCount(): number {
    return this.sessions.size;
  }
}
