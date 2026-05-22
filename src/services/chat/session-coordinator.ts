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
import { cloneAndReadRepo, readWorkspaceFiles } from './workspace-file-reader';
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
  /**
   * Optional async factory that returns the contents of all workspace
   * `source-code*` folders as a { relativePath: content } map.
   * Called when the active workflow contains a planner-gwp agent.
   */
  getSourceCodePayload?: () => Promise<Record<string, string>>;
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
  /** Sessions whose last execution payload contained a planner-gwp-* agent. */
  private readonly sessionPlannerGwpWorkflows = new Set<string>();
  /**
   * Per-session source-code payloads collected via workspace_action events
   * (either from a background clone or a user-confirmed workspace scan).
   * Merged with `sourceCodePayload` on the next execution turn.
   */
  private readonly sessionPendingSourceCode = new Map<string, Record<string, string>>();
  /**
   * Files collected from a `clone_repo` workspace_action, persisted for the
   * full session lifetime so they are available on EVERY subsequent turn
   * (plan re-fire, approval, and execution). Never one-shot deleted.
   * A new clone for the same session overwrites the previous entry.
   */
  private readonly sessionClonedFiles = new Map<string, Record<string, string>>();
  private activeSessionId: string | undefined;
  private currentExecutingSessionId: string | undefined;
  private inProgressTurn: ResumeTurnSnapshot | undefined;
  private turnAbort: AbortController | undefined;
  private persisting = false;
  /** Resolves when the user selects a folder via the inline folderPickerPrompt card. */
  private _pendingFolderPick: ((path: string | undefined) => void) | null = null;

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
        // Detect planner-gwp agents in the payload so source_code is attached
        // when the user approves this plan.
        const matches = Array.isArray(payload['matches'])
          ? (payload['matches'] as Record<string, unknown>[])
          : [];
        const hasPlannerGwp = matches.some((m) => {
          const agent = m['primaryAgent'] as Record<string, unknown> | undefined;
          const agentId = ((agent?.['agentId'] ?? m['matchedAgentId']) as string | undefined) ?? '';
          return agentId.startsWith('planner-gwp-');
        });
        if (hasPlannerGwp) {
          this.sessionPlannerGwpWorkflows.add(session.id);
          console.log(`[Canvas] Planner-GWP agent detected in workflow ${workflowId} — source_code will be attached on approval.`);
        }
        await this.deps.onExecutionPayloadReady?.(workflowId, payload, planVersion, planVersionCount);
      },
      // Handle workspace_action SSE events from the backend.
      onWorkspaceAction: (action, workflowId, url) => {
        if (action === 'clone_repo') {
          void this.handleCloneRepo(session.id, workflowId, url ?? '', text, allowedTools, mode);
        } else if (action === 'scan_workspace') {
          void this.handleScanWorkspace(session.id, workflowId, text, allowedTools, mode);
        }
      },
    };

    // Detect version intent (e.g. "execute v1", "run the previous one") and
    // build an extraBody override so the backend runs the requested historical
    // plan version instead of the latest.
    const wfState = this.sessionWorkflowState.get(session.id);
    const versionIntent = detectVersionIntent(text, wfState?.workflowId, wfState?.planVersion);

    // If this session has a planner-gwp workflow, attach all source-code folder
    // contents so the backend planner has the codebase available for analysis.
    // Also merge any files collected via workspace_action (clone_repo / scan_workspace).
    let sourceCodePayload: Record<string, string> | undefined;
    if (this.sessionPlannerGwpWorkflows.has(session.id) && this.deps.getSourceCodePayload) {
      try {
        const files = await this.deps.getSourceCodePayload();
        if (Object.keys(files).length > 0) {
          sourceCodePayload = files;
          console.log(`[Canvas] Attaching source_code payload (${Object.keys(files).length} files) for planner-gwp workflow.`);
        }
      } catch (err) {
        console.error('[Canvas] Failed to read source-code folders:', err);
      }
    }

    // Merge workspace_action-collected files (clone or scan) on top.
    const pendingFiles = this.sessionPendingSourceCode.get(session.id);
    if (pendingFiles && Object.keys(pendingFiles).length > 0) {
      sourceCodePayload = { ...(sourceCodePayload ?? {}), ...pendingFiles };
      // Consume the pending payload — it's a one-shot attachment.
      this.sessionPendingSourceCode.delete(session.id);
      console.log(`[Canvas] Merged workspace_action source_code (${Object.keys(pendingFiles).length} files) into payload.`);
    }

    // Always merge cloned-repo files (persistent across all turns).
    // This ensures gwp-planner receives the cloned files during execution
    // even though sessionPendingSourceCode was already consumed on the
    // plan re-fire turn.
    const clonedFiles = this.sessionClonedFiles.get(session.id);
    if (clonedFiles && Object.keys(clonedFiles).length > 0) {
      sourceCodePayload = { ...(sourceCodePayload ?? {}), ...clonedFiles };
      console.log(`[Canvas] Merged cloned repo files (${Object.keys(clonedFiles).length} files) into source_code payload.`);
    }

    const extraBodyOverride: Record<string, unknown> | undefined =
      versionIntent || sourceCodePayload || attachment
        ? {
            ...(versionIntent
              ? { workflow_id: versionIntent.workflowId, target_plan_version: versionIntent.targetPlanVersion }
              : {}),
            ...(sourceCodePayload ? { source_code: sourceCodePayload } : {}),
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
        `[Canvas] Version intent detected: target_plan_version=${versionIntent.targetPlanVersion} workflow_id=${versionIntent.workflowId}`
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

  // ---------------------------------------------------------------------------
  // workspace_action handlers
  // ---------------------------------------------------------------------------

  /**
   * Handles `clone_repo` workspace_action.
   *
   * The backend halts the current turn (emits `[DONE]`) after sending this
   * event, waiting for the FE to supply the cloned files.
   *
   * This handler:
   *  1. Clones `url` into the VS Code workspace folder.
   *  2. Stores the files in `sessionPendingSourceCode` (one-shot, for the
   *     re-fired turn) and `sessionClonedFiles` (persistent, for every
   *     subsequent turn including gwp-planner execution).
   *  3. Rolls back the stale turn from message history.
   *  4. Re-fires the original prompt with `source_code` so the backend
   *     proceeds to planning (Case 3 in Gate 3).
   */
  private async handleCloneRepo(
    sessionId: string,
    _workflowId: string,
    url: string,
    originalText: string,
    allowedTools: readonly string[] | undefined,
    mode: import('../../views/chat/chat-message-handler').ChatMode | undefined
  ): Promise<void> {
    if (!url) {
      console.warn('[Canvas] workspace_action clone_repo received without url — skipping.');
      return;
    }
    const session = this.sessions.get(sessionId);
    if (!session) return;

    console.log(`[Canvas] workspace_action clone_repo: cloning ${url} for session ${sessionId}`);
    this.deps.post({ type: 'textDelta', text: `\n\n> ⏳ Cloning repository \`${url}\`…` });
    try {
      // Clone into the first VS Code workspace folder so the repo appears as
      // a subfolder directly in the Explorer. Falls back to os.tmpdir() if no
      // workspace is open. The subfolder is already visible — no need to call
      // updateWorkspaceFolders.
      const wsRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
      const destDir = wsRoot ?? undefined;
      const { clonedPath, files } = await cloneAndReadRepo(url, ({ content }) => {
        console.log(`[Canvas] clone progress: ${content}`);
      }, destDir);
      // Store in both maps:
      // - sessionPendingSourceCode: one-shot, consumed on the next re-fired turn
      // - sessionClonedFiles: persistent, merged into source_code on EVERY
      //   subsequent turn (including user approval and gwp-planner execution)
      this.sessionPendingSourceCode.set(sessionId, files);
      this.sessionClonedFiles.set(sessionId, files);
      console.log(`[Canvas] clone_repo complete — ${Object.keys(files).length} files indexed for session ${sessionId}`);
      this.deps.post({ type: 'textDelta', text: `\n> ✅ Repository cloned — ${Object.keys(files).length} files ready. Re-sending your request with source code…` });

      // The backend halted after emitting clone_repo ([DONE] was sent).
      // Roll back the stale turn (user + assistant messages pushed by the
      // now-completed executeChatTurn) then re-fire the original prompt so
      // Turn 2 carries source_code and the backend proceeds to planning.
      if (session.messages.length > 0 && session.messages[session.messages.length - 1]?.role === 'assistant') {
        session.messages.pop();
      }
      if (session.messages.length > 0 && session.messages[session.messages.length - 1]?.role === 'user') {
        session.messages.pop();
      }

      // Initialise the webview's streaming state before firing Turn 2.
      // handlePrompt is called programmatically (not via handleSend()), so
      // streamingSessionRef in the webview is still null from Turn 1's teardown.
      // Posting resumeTurn here re-arms the ref so textDelta events are rendered.
      this.deps.post({
        type: 'resumeTurn',
        snapshot: {
          sessionId,
          turnId: `${sessionId}-${Date.now().toString(36)}`,
          startedAt: Date.now(),
          thinkingText: '',
          assistantText: '',
          tools: [],
          streaming: true,
        },
      });
      await this.handlePrompt(originalText, allowedTools, mode);
    } catch (err) {
      console.error('[Canvas] clone_repo failed:', err);
      this.deps.post({ type: 'textDelta', text: `\n> ⚠️ Clone failed: ${String(err)}` });
    }
  }

  /**
   * Handles `scan_workspace` workspace_action.
   *
   * The backend has halted ([DONE] already sent). We prompt the user for
   * their workspace folder, read the source files, then re-send the original
   * user message with `source_code` in the request body.
   */
  private async handleScanWorkspace(
    sessionId: string,
    _workflowId: string,
    originalText: string,
    allowedTools: readonly string[] | undefined,
    mode: import('../../views/chat/chat-message-handler').ChatMode | undefined
  ): Promise<void> {
    const session = this.sessions.get(sessionId);
    if (!session) return;

    // Guard against double-firing (e.g. if the same SSE event is parsed twice).
    if (this._pendingFolderPick) {
      console.warn('[Canvas] handleScanWorkspace called while a folder pick is already pending — ignoring duplicate.');
      return;
    }

    // Determine the workspace folder to scan.
    // Post an inline card to the chat so the user can browse from within the panel.
    // Pre-populate defaultPath with the open workspace (if any) so it's shown as a hint.
    const defaultPath = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    console.log('[Canvas] handleScanWorkspace: posting folderPickerPrompt, defaultPath:', defaultPath);
    this.deps.post({ type: 'folderPickerPrompt', defaultPath });

    // Await the user clicking "Browse for folder…" in the inline card.
    // view-provider calls resolveFolderPick() once the native picker returns.
    const folderPath = await new Promise<string | undefined>((resolve) => {
      this._pendingFolderPick = resolve;
    });
    this._pendingFolderPick = null;

    if (!folderPath) {
      console.log('[Canvas] scan_workspace cancelled — user did not pick a folder.');
      return;
    }

    // Re-arm the webview streaming ref before posting progress text and re-firing the turn.
    this.deps.post({
      type: 'resumeTurn',
      snapshot: {
        sessionId,
        turnId: `${sessionId}-${Date.now().toString(36)}`,
        startedAt: Date.now(),
        thinkingText: '',
        assistantText: '',
        tools: [],
        streaming: true,
      },
    });

    console.log(`[Canvas] scan_workspace: reading files from ${folderPath}`);
    this.deps.post({ type: 'textDelta', text: `⏳ Scanning workspace \`${folderPath}\`…` });

    let files: Record<string, string>;
    try {
      files = await readWorkspaceFiles(folderPath);
    } catch (err) {
      console.error('[Canvas] scan_workspace readWorkspaceFiles failed:', err);
      this.deps.post({ type: 'textDelta', text: `\n> ⚠️ Workspace scan failed: ${String(err)}` });
      return;
    }

    console.log(`[Canvas] scan_workspace: ${Object.keys(files).length} files read from ${folderPath}`);
    this.deps.post({
      type: 'textDelta',
      text: `\n> ✅ Workspace scanned — ${Object.keys(files).length} files indexed. Re-sending your request with source code…`,
    });

    // Store for the re-send, then roll the session history back to before the
    // turn that triggered the scan. By the time handleScanWorkspace runs (after
    // awaiting user dialog + file I/O), executeChatTurn has already completed and
    // pushed BOTH the user message and the assistant reply. We need to remove
    // that entire pair so the re-sent handlePrompt starts from a clean state.
    this.sessionPendingSourceCode.set(sessionId, files);

    // Pop the assistant reply (last message added by executeChatTurn).
    if (session.messages.length > 0 && session.messages[session.messages.length - 1]?.role === 'assistant') {
      session.messages.pop();
    }
    // Pop the original user message that triggered the scan.
    if (session.messages.length > 0 && session.messages[session.messages.length - 1]?.role === 'user') {
      session.messages.pop();
    }

    // Re-trigger the original prompt with source_code now available.
    // Initialise the webview's streaming state before firing the re-send turn.
    this.deps.post({
      type: 'resumeTurn',
      snapshot: {
        sessionId,
        turnId: `${sessionId}-${Date.now().toString(36)}`,
        startedAt: Date.now(),
        thinkingText: '',
        assistantText: '',
        tools: [],
        streaming: true,
      },
    });
    await this.handlePrompt(originalText, allowedTools, mode);
  }

  private postWithTurnTracking(msg: ChatWebviewMessage): void {
    this.updateInProgressTurn(msg);
    this.deps.post(msg);
  }

  /**
   * Called by the view-provider after the user selects a folder via
   * VS Code's native showOpenDialog (triggered by the inline folderPickerPrompt card).
   * Resolves the pending Promise in handleScanWorkspace.
   */
  resolveFolderPick(path: string | undefined): void {
    if (this._pendingFolderPick) {
      this._pendingFolderPick(path);
      this._pendingFolderPick = null;
    }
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
    await this.handlePrompt(prompt, ACTION_TOOL_MAP[meta.action], undefined, attachment);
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
