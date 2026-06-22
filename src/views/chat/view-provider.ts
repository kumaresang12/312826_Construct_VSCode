/**
 * Chat view provider — sidebar WebviewView for prompts and streaming LLM responses.
 *
 * Thin provider that delegates session and elicitation logic to ChatSessionCoordinator.
 * Supports multiple concurrent sessions with tab-based switching in the webview.
 *
 * @module views/chat/view-provider
 */

import type { ElicitResult } from '@modelcontextprotocol/sdk/types.js';
import * as fs from 'fs';
import * as https from 'https';
import * as http from 'http';
import * as path from 'path';
import * as vscode from 'vscode';
import * as l10n from '@vscode/l10n';
import type { KeycloakAuthProvider } from '../../auth/keycloakAuth';
import type { ModelPort } from '../../brain/ports';
import type { ChatTool } from '../../chat/types';
import type { ElicitationMediator } from '../../host/chat-composition';
import type { JourneyActionMeta } from '../../journey/types';
import type { McpClientManager } from '../../mcp/client-manager';
import type { ProjectStateChecker } from '../../project/state-checker';
import { gatherAgentContext, type WorkspaceFiles } from '../../services/chat/agent-context';
import { ConversationStore } from '../../services/chat/conversation-store';
import type { ChatWebviewMessage } from '../../services/chat/messages';
import {
    ChatSessionCoordinator,
    type ChatSessionCoordinatorDeps,
} from '../../services/chat/session-coordinator';
import { parseElicitationAction } from '../../services/chat/utils';
import type { ElicitationRequestParams } from '../../tools/types';
import type { OnStepFailedCallback, OnStepSkippedCallback } from '../../services/chat/webview-sink';
import { PLACEHOLDER_MODEL } from '../../transport/client';
import { clearModelsCache, fetchAvailableModels } from '../../transport/models';
import { BoardEditorProvider } from '../board/provider';
import { getWebviewHtml } from '../webview-html';
import { dispatchChatMessage } from './chat-message-handler';
import { showNativeElicitation } from './native-elicitation';
// TEMPORARY comment removed — tenant binding is now in .rai/.tenant
import { readProject, readAndVerifyTenantBinding, writeTenantBinding, resetTenantBinding } from '../../project/manager';
import { VsCodeProjectRepository } from '../../project/vscode-repository';
import { aslFetch } from '../../transport/asl-fetch';

/** View type for the chat sidebar view. */
export const CHAT_VIEW_TYPE = 'construct.chat';

/** Context key controlling visibility of the session-switcher button. */
const MULTI_SESSION_CONTEXT_KEY = 'construct.chat.hasMultipleSessions';

/**
 * Manages the chat WebviewView in the Construct sidebar.
 * Delegates session lifecycle and elicitation to ChatSessionCoordinator.
 */
export class ChatViewProvider implements vscode.WebviewViewProvider {
  private view: vscode.WebviewView | undefined;
  private coordinator: ChatSessionCoordinator | undefined;
  /** The model currently selected by the user; drives all turns. */
  private currentModel: string = PLACEHOLDER_MODEL;
  /** Client list fetched from ASL; used to map button label → client_id when picker is clicked. */
  private _pendingClients: Array<{ client_id: string; client_name: string }> = [];
  /** Tracks where in the sign-in selection flow we are. */
  private _selectionState: 'idle' | 'picker' | 'confirming' = 'idle';
  /** Holds the tentative client choice while waiting for YES/NO confirmation. */
  private _pendingConfirmClient: { client_id: string; client_name: string } | null = null;

  /**
   * @param extensionUri - Extension root URI for webview assets
   * @param getModelPort - Async factory for the Anthropic-backed model port
   * @param getModel - Returns the configured model identifier (used as initial default)
   * @param localTools - Tool catalog (file ops, plans, journey, etc.)
   * @param mcpManager - MCP client manager; undefined when no servers configured
   * @param projectStateChecker - Checks project state (published, workflow stage)
   * @param mediator - Elicitation mediator for routing requests
   * @param getBackendUrl - Returns the backend (Integration Hub) URL from project config
   * @param workspaceFolder - Workspace root URI for conversation storage
   * @param setSelectedModel - Called when the webview selects a new model
   * @param onExecutionPayloadReady - Called on host when execution_payload_ready arrives
   * @param onStepCompleted - Called on host when a step completes with markdown output
   * @param keycloakAuth - Auth provider for triggering SSO when IH is selected
   */
  constructor(
    private readonly extensionUri: vscode.Uri,
    private readonly getModelPort: (model: string) => Promise<ModelPort>,
    private readonly getModel: () => string,
    private readonly localTools: ChatTool[],
    private readonly mcpManager: McpClientManager | undefined,
    private readonly projectStateChecker?: ProjectStateChecker,
    private readonly mediator?: ElicitationMediator,
    private readonly getBackendUrl?: () => Promise<string | undefined>,
    private readonly workspaceFolder?: vscode.Uri,
    private readonly executionWatcher?: import('../../services/execution-watcher').ExecutionWatcher,
    private readonly setSelectedModel: (model: string) => void = () => {},
    private readonly onExecutionPayloadReady?: (
      workflowId: string,
      payload: Record<string, unknown>,
      planVersion?: number,
      planVersionCount?: number
    ) => void,
    private readonly onStepCompleted?: (stepNumber: number, output: string) => void,
    private readonly keycloakAuth?: KeycloakAuthProvider,
    private readonly onConversationTitle?: (title: string, workflowId?: string) => void,
    private readonly onStepStarted?: (stepNumber: number, stepName?: string) => void,
    private readonly onStepFailed?: OnStepFailedCallback,
    private readonly onStepSkipped?: OnStepSkippedCallback,
    private readonly onJourneyThinking?: () => void,
    private readonly onWebviewReady?: () => void,
    private readonly onExecutionBlocked?: (unmappedSteps: string[], message: string) => void,
    private readonly workspaceState?: vscode.Memento,
    private readonly onCancelTurn?: () => void,
    private readonly authMode: string = 'keycloak',
    private readonly hostedBackendUrl: string = '',
  ) {
    this.currentModel = this.getModel();
    if (this.mediator) {
      this.mediator.setHandler((params) => this.requestElicitation(params));
    }
  }

  resolveWebviewView(
    webviewView: vscode.WebviewView,
    _context: vscode.WebviewViewResolveContext,
    _token: vscode.CancellationToken
  ): void | Thenable<void> {
    this.view = webviewView;
    webviewView.webview.options = {
      enableScripts: true,
      localResourceRoots: [this.extensionUri],
    };
    void this.setupView();
  }

  private async setupView(): Promise<void> {
    if (!this.view) {
      return;
    }
    this.view.webview.html = await getWebviewHtml(this.view.webview, this.extensionUri, 'chat', vscode.l10n.bundle);
    this.view.webview.onDidReceiveMessage((msg: unknown) => {
      dispatchChatMessage(
        msg,
        {
          onReady: () => {
            // Generated by GitHub Copilot
            // Initialize from disk first, then run auth+model init so that
            // setAslUrl() is guaranteed to have been called before any sign-in
            // attempt. Previously these ran concurrently, meaning the sign-in
            // button could appear before _aslUrl was set — causing login() to
            // throw silently and the button to appear dead after a VS Code restart.
            void this.getCoordinator()
              .initializeFromDisk()
              .then(() => {
                this.getCoordinator().handleWebviewReady();
                this.updateViewState();
                this.onWebviewReady?.();
                return this.initAuthAndModels();
              })
              .catch((e) => console.error('Failed to initialize from disk:', e));
          },
          onSendPrompt: (text, model, mode, attachment) => {
            if (model) {
              this.currentModel = model;
              this.setSelectedModel(model);
            }
            // Intercept BUTTON_GROUP clicks from the in-chat client picker and YES/NO confirmation.
            if (this._selectionState !== 'idle') {
              void this._handleClientPickerSendPrompt(text);
              return;
            }
            // Block free-text sends until a client binding is verified in .rai/.tenant.
            // In apiKey mode there is no Keycloak tenancy, so skip the binding check entirely.
            if (this.authMode !== 'keycloak') {
              void this.getCoordinator()
                .handlePrompt(text, undefined, mode, attachment)
                .then(() => this.updateViewState());
              return;
            }
            if (this.workspaceFolder) {
              const repo = new VsCodeProjectRepository(this.workspaceFolder, this.workspaceState);
              void readProject(repo).then(async (project) => {
                if (!project?.projectHash) {
                  // No project at all — let the turn through.
                  void this.getCoordinator()
                    .handlePrompt(text, undefined, mode)
                    .then(() => this.updateViewState());
                  return;
                }
                const result = await readAndVerifyTenantBinding(repo, project.projectHash);
                if (result.status === 'valid') {
                  // Await S3 upload — if it fails, abort the turn and show an error.
                  if (attachment) {
                    if (!project?.auxiliaryServiceUrl) {
                      void vscode.window.showErrorMessage(vscode.l10n.t('Auxiliary service URL not configured. Please set the Auxiliary Service URL in Construct settings.'));
                      return;
                    }
                    const aslUrl = project.auxiliaryServiceUrl;
                    this.post({ type: 'fileUploading' });
                    const s3Result = await this._uploadAttachmentToS3(aslUrl, attachment);
                    this.post({ type: 'fileUploadDone' });
                    if (!s3Result) {
                      // S3 upload failed — fall back to inline content so the turn
                      // still fires using the file already held in memory locally.
                      void vscode.window.showWarningMessage(
                        vscode.l10n.t("Storage upload failed for '{0}' — using local copy instead.", attachment.filename)
                      );
                      const inlineAttachment = {
                        filename: attachment.filename,
                        contentType: attachment.contentType,
                        content: attachment.content,
                      };
                      void this.getCoordinator()
                        .handlePrompt(text, undefined, mode, inlineAttachment)
                        .then(() => this.updateViewState());
                    } else {
                      const resolvedAttachment = { ...attachment, s3Key: s3Result.s3Key, s3Bucket: s3Result.s3Bucket };
                      void this.getCoordinator()
                        .handlePrompt(text, undefined, mode, resolvedAttachment)
                        .then(() => this.updateViewState());
                    }
                  } else {
                    void this.getCoordinator()
                      .handlePrompt(text, undefined, mode)
                      .then(() => this.updateViewState());
                  }
                } else {
                  void vscode.window.showWarningMessage(
                    vscode.l10n.t('Please select a client engagement from the chat to continue.')
                  );
                }
              });
            } else {
              void this.getCoordinator()
                .handlePrompt(text, undefined, mode, attachment)
                .then(() => this.updateViewState());
            }
          },
          onNewChat: () => {
            this.getCoordinator().newSession();
            this.updateViewState();
          },
          onSwitchSession: (id) => {
            this.getCoordinator().switchSession(id);
            this.updateViewState();
          },
          onCloseSession: (id) => {
            this.getCoordinator().closeSession(id);
            this.updateViewState();
          },
          onElicitationResponse: (requestId, action, content) => {
            this.getCoordinator().resolveElicitation(requestId, action, content);
          },
          onGatherAgentContext: () => {
            void this.gatherAndPostAgentContext();
          },
          onCancelTurn: () => {
            this.cancelTurn();
          },
          onRequestIhModels: () => {
            void this.handleRequestIhModels();
          },
          onModelSelected: (model) => {
            this.currentModel = model;
          },
          onRefreshSession: () => {
            void this._handleRefreshSession();
          },
          onIdleSignOut: () => {
            void this.signOut();
          },
          onGeneratePpt: (chatId) => {
            void this._handleGeneratePpt(chatId);
          },
          onDownloadPpt: (presignedUrl, chatId) => {
            void this._handleDownloadPpt(presignedUrl, chatId);
          },
        },
        parseElicitationAction
      );
    });
  }

  private getCoordinator(): ChatSessionCoordinator {
    if (!this.coordinator) {
      if (!this.projectStateChecker) {
        throw new Error('ChatViewProvider requires ProjectStateChecker');
      }
      const conversationStore = this.workspaceFolder
        ? new ConversationStore(this.workspaceFolder)
        : undefined;

      const deps: ChatSessionCoordinatorDeps = {
        getModel: () => this.currentModel,
        getModelPort: this.getModelPort,
        localTools: this.localTools,
        mcpManager: this.mcpManager,
        projectStateChecker: this.projectStateChecker,
        getBackendUrl: this.getBackendUrl ?? (async () => undefined),
        requestApproval: this.mediator?.requestApproval,
        executionWatcher: this.executionWatcher,
        onExecutionPayloadReady: this.onExecutionPayloadReady,
        onStepCompleted: this.onStepCompleted,
        onConversationTitle: this.onConversationTitle,
        onStepStarted: this.onStepStarted,
        onStepFailed: this.onStepFailed,
        onStepSkipped: this.onStepSkipped,
        onJourneyThinking: this.onJourneyThinking,
        onExecutionBlocked: this.onExecutionBlocked,
        post: (msg) => this.post(msg),
        showView: () => this.view?.show?.(true),
        conversationStore,
        currentModel: this.currentModel,
      };
      this.coordinator = new ChatSessionCoordinator(deps);
    }
    return this.coordinator;
  }

  private updateViewState(): void {
    if (this.view) {
      this.view.title = vscode.l10n.t('Chat');
    }
    void vscode.commands.executeCommand(
      'setContext',
      MULTI_SESSION_CONTEXT_KEY,
      this.getCoordinator().getSessionCount() > 1
    );
  }

  /**
   * Creates a new chat session, sets it as active, and notifies the webview.
   */
  newSession(): string {
    const id = this.getCoordinator().newSession();
    this.updateViewState();
    return id;
  }

  /**
   * Switches the active session and notifies the webview.
   */
  switchSession(sessionId: string): void {
    this.getCoordinator().switchSession(sessionId);
    this.updateViewState();
  }

  /**
   * Opens a QuickPick to let the user switch between sessions.
   */
  async showSessionPicker(): Promise<void> {
    const items = this.getCoordinator().getSessionsForPicker();
    const picked = await vscode.window.showQuickPick(items, {
      placeHolder: vscode.l10n.t('Switch to chat session'),
    });
    if (picked) {
      this.switchSession(picked.sessionId);
    }
  }

  /**
   * Shows the chat view in the sidebar, creates a new session, and focuses the Construct view container.
   */
  createOrShow(): string {
    const sessionId = this.getCoordinator().newSession();
    this.view?.show?.(true);
    void vscode.commands.executeCommand('workbench.view.extension.construct');
    this.updateViewState();
    return sessionId;
  }

  /**
   * Reveals the sidebar without creating a new session.
   */
  reveal(): void {
    this.view?.show?.(true);
    void vscode.commands.executeCommand('workbench.view.extension.construct');
  }

  /**
   * Submits a journey action to the active chat session.
   */
  async submitJourneyAction(
    meta: JourneyActionMeta,
    prompt: string,
    _sessionId?: string,
    attachment?: import('./chat-message-handler').ChatFileAttachment
  ): Promise<void> {
    this.reveal();
    await this.getCoordinator().submitJourneyAction(meta, prompt, attachment);
    this.updateViewState();
  }

  getCurrentExecutingSessionId(): string | undefined {
    return this.getCoordinator().getCurrentExecutingSessionId();
  }

  async requestElicitation(params: ElicitationRequestParams): Promise<ElicitResult> {
    // Render using VS Code native UI (QuickPick / InputBox) rather than the
    // webview form, so the prompt appears as standard VS Code chrome.
    return showNativeElicitation(params);
  }

  /** Aborts the currently running turn. Safe to call when nothing is running. */
  cancelTurn(): void {
    this.getCoordinator().cancelTurn();
    this.onCancelTurn?.();
  }

  /**
   * Called when the user clicks "Yes, Generate PPT" in the webview.
   * Calls the BFF POST /v1/tools/generate-ppt, then posts pptReady or pptError.
   */
  private async _handleGeneratePpt(chatId: string): Promise<void> {
    const backendUrl = await this.getBackendUrl?.();
    if (!backendUrl) {
      this.post({ type: 'pptError', message: 'Backend URL not configured.' });
      return;
    }
    // Immediately notify webview so it can show a spinner.
    this.post({ type: 'pptGenerating', chatId });

    let token: string | undefined;
    if (this.keycloakAuth) {
      token = await this.keycloakAuth.getValidToken();
    }

    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (token) {
      headers['Authorization'] = `Bearer ${token}`;
    }

    try {
      const url = `${backendUrl.replace(/\/$/, '')}/v1/tools/generate-ppt?chat_id=${encodeURIComponent(chatId)}`;
      const resp = await fetch(url, { method: 'POST', headers });
      if (!resp.ok) {
        const body = await resp.text().catch(() => '');
        this.post({
          type: 'pptError',
          message: `PPT generation failed (HTTP ${resp.status}): ${body.slice(0, 200)}`,
        });
        return;
      }
      const data = (await resp.json()) as Record<string, unknown>;
      const presignedUrl = typeof data.presigned_url === 'string' ? data.presigned_url : '';
      if (presignedUrl) {
        this.post({ type: 'pptReady', presignedUrl, chatId });
      } else {
        this.post({
          type: 'pptError',
          message: typeof data.message === 'string' ? data.message : 'No PPT URL returned.',
        });
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.post({ type: 'pptError', message: `PPT generation error: ${msg}` });
    }
  }

  private async _handleDownloadPpt(presignedUrl: string, _chatId: string): Promise<void> {
    // Determine workspace root — fall back to home dir if no folder is open.
    const workspaceRoot =
      vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? process.env['HOME'] ?? '.';
    const slideDir = path.join(workspaceRoot, 'slide-deck');
    fs.mkdirSync(slideDir, { recursive: true });

    // Derive a timestamped filename.
    const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
    const destPath = path.join(slideDir, `presentation-${timestamp}.pptx`);
    const dest = fs.createWriteStream(destPath);

    const protocol = presignedUrl.startsWith('https') ? https : http;
    await new Promise<void>((resolve, reject) => {
      protocol
        .get(presignedUrl, (res) => {
          if (res.statusCode !== 200) {
            dest.destroy();
            reject(new Error(`Download failed: HTTP ${res.statusCode ?? 'unknown'}`));
            return;
          }
          res.pipe(dest);
          dest.on('finish', () => {
            dest.close();
            resolve();
          });
          dest.on('error', reject);
          res.on('error', reject);
        })
        .on('error', reject);
    });

    const destUri = vscode.Uri.file(destPath);
    const openFolderLabel = l10n.t('Open Folder');
    void vscode.window
      .showInformationMessage(l10n.t('PPT saved to slide-deck/{0}', path.basename(destPath)), openFolderLabel)
      .then((choice) => {
        if (choice === openFolderLabel) {
          void vscode.commands.executeCommand('revealFileInOS', destUri);
        }
      });
    }

  /**
   * Refreshes the Keycloak session in response to the webview idle-session manager.
   * Posts `sessionRefreshed` on success so the webview dismisses the warning modal;
   * posts `authRequired` on failure to force re-login.
   */
  private async _handleRefreshSession(): Promise<void> {
    if (!this.keycloakAuth) {
      // Non-keycloak mode — nothing to refresh; treat as success.
      this.post({ type: 'sessionRefreshed' });
      return;
    }
    const ok = await this.keycloakAuth.refreshSession();
    if (ok) {
      this.post({ type: 'sessionRefreshed' });
    } else {
      this.post({ type: 'authRequired' });
      // Lock all open board/journey/plan panels — token refresh failed mid-session.
      BoardEditorProvider.broadcastSignedOut();
    }
  }

  /**
   * Fire-and-forget S3 upload of a file attachment via ASL.
   *
   * Uploads a file attachment to S3 via ASL and returns the s3Key + s3Bucket.
   * Returns null on failure (caller falls back to inline content — Phase 1 path).
   * Silent on failure — no warning modal; the turn fires anyway with inline content.
   */
  private async _uploadAttachmentToS3(
    aslUrl: string,
    attachment: import('./chat-message-handler').ChatFileAttachment
  ): Promise<{ s3Key: string; s3Bucket: string } | null> {
    try {
      const formData = new FormData();
      const blob = new Blob([attachment.content], { type: attachment.contentType });
      formData.append('file', blob, attachment.filename);

      const resp = await aslFetch(`${aslUrl}/v1/upload`, {
        method: 'POST',
        body: formData,
      });

      if (!resp.ok) {
        const detail = await resp.text().catch(() => resp.statusText);
        throw new Error(`HTTP ${resp.status}: ${detail}`);
      }

      const data = (await resp.json()) as { s3_key: string; s3_bucket: string };
      return { s3Key: data.s3_key, s3Bucket: data.s3_bucket };
    } catch (err) {
      console.error('[S3_UPLOAD] Upload failed, falling back to inline content:', err);
      return null;
    }
  }

  /**
   * Signs the user out: clears the stored token and tells the webview to show
   * the sign-in welcome screen. Called by the `construct.signOut` command.
   */
  async signOut(): Promise<void> {
    if (this.keycloakAuth) {
      await this.keycloakAuth.signOut();
    }
    // Push authRequired so the chat webview reverts to the welcome/sign-in screen.
    this.post({ type: 'authRequired' });
    // Notify all open board/journey/plan panels so they show a lock screen immediately.
    BoardEditorProvider.broadcastSignedOut();
    vscode.window.showInformationMessage(vscode.l10n.t('Construct: Signed out successfully.'));
  }

  /**
   * Called on webview ready. If a valid token already exists, fetches models
   * silently. Otherwise posts `authRequired` so the webview shows the sign-in
   * welcome screen — no browser popup until the user clicks Sign In.
   */
  private async initAuthAndModels(): Promise<void> {
    if (this.keycloakAuth) {
      if (this.authMode === 'keycloak') {
        const token = await this.keycloakAuth.getValidToken();
        if (!token) {
          // No valid token — lock chat and all board/journey/plan panels.
          // broadcastSignedOut sets _isSignedOut=true so any panel that opens
          // later also receives authRequired on its first ready message.
          this.post({ type: 'authRequired' });
          BoardEditorProvider.broadcastSignedOut();
          return;
        }
      }
    }
    // Token exists (or not in keycloak mode) — unlock boards and fetch models.
    BoardEditorProvider.broadcastSignedIn();
    await this.fetchAndPostModels();
  }

  /**
   * Triggers SSO login if needed, then fetches available models from the IH
   * backend and pushes them to the webview via `availableModels`.
   * Called when the user explicitly clicks "Sign In".
   */
  private async handleRequestIhModels(): Promise<void> {
    if (this.keycloakAuth) {
      if (this.authMode === 'keycloak') {
        const token = await this.keycloakAuth.getValidToken();
        if (!token) {
          try {
            await this.keycloakAuth.login();
          } catch {
            // Login failure is non-fatal; proceed with whatever token state exists.
          }
        }
      }
    }
    // Unlock board/journey/plan panels immediately after auth completes.
    BoardEditorProvider.broadcastSignedIn();
    await this.fetchAndPostModels();
  }

  /**
   * Fetches available models from the IH backend and posts them to the webview.
   * Sets currentModel to the first real model so the sign-in silent turn uses
   * the correct (OpenAI-compat) model port, not the Anthropic SDK placeholder.
   */
  private async fetchAndPostModels(): Promise<void> {
    // Use project backendUrl if available; fall back to hosted-mode URL passed
    // at activation time — reliable even when workspace settings have a timing race.
    let backendUrl = await this.getBackendUrl?.();
    if (!backendUrl && this.hostedBackendUrl) {
      backendUrl = this.hostedBackendUrl;
    }
    if (!backendUrl) {
      return;
    }

    // Always clear the cache so an explicit re-select of Integration Hub fetches fresh models.
    clearModelsCache();
    const models = await fetchAvailableModels(backendUrl);
    const realModels = models.filter((m) => m.id !== PLACEHOLDER_MODEL);
    if (realModels.length > 0) {
      // Eagerly update currentModel so handleSilentTurn uses the correct model port.
      // IH models (bedrock-claude-*) use createOpenAICompatModelPort — not the
      // Anthropic SDK path — avoiding the 405 on /v1/messages.
      this.currentModel = realModels[0]!.id;
      this.post({
        type: 'availableModels',
        models: realModels.map((m) => ({ id: m.id, label: m.label })),
      });
      await this._runSignInFlow();
    }
  }

  /**
   * Post-sign-in flow.
   *
   * Path A — valid .rai/.tenant exists:
   *   Re-cache the scope token if needed and return.
   *
   * Path B — .rai/.tenant missing:
   *   Fetch client list from ASL, fire silent IH turn with [SIGN_IN_CONTEXT].
   *   IH greets + shows picker. Sets _awaitingClientSelection.
   *
   * Path C — .rai/.tenant tampered:
   *   Fire silent IH turn with [SIGN_IN_CONTEXT] reason=binding_invalid.
   *   IH explains the issue and refuses to continue until user resets.
   */
  private async _runSignInFlow(): Promise<void> {
    // Tenancy/client selection is Keycloak-only. Skip entirely in apiKey mode.
    if (this.authMode !== 'keycloak') {
      return;
    }

    if (!this.workspaceFolder) {
      return;
    }
    const repo = new VsCodeProjectRepository(this.workspaceFolder, this.workspaceState);
    const project = await readProject(repo);

    if (project?.projectHash) {
      const result = await readAndVerifyTenantBinding(repo, project.projectHash);

      if (result.status === 'valid') {
        // Client already chosen and binding is intact — re-cache scope token.
        if (this.keycloakAuth && !(await this.keycloakAuth.getScopeToken())) {
          await this.keycloakAuth.fetchAndCacheScopeToken(result.binding.clientId);
        }
        // Push client name to webview so the toolbar badge is populated on load.
        this.post({ type: 'clientName', name: result.binding.clientName });
        return;
      }

      if (result.status === 'tampered') {
        // Binding exists but checksum mismatch — tell IH, which will block the
        // session and instruct the user to run Construct: Reset Client Binding.
        const firstName = this.keycloakAuth
          ? await this.keycloakAuth.getFirstName()
          : 'Consultant';
        const tamperedText = `[SIGN_IN_CONTEXT] user_name=${firstName}, reason=binding_invalid`;
        void this.getCoordinator().handleSilentTurn(tamperedText, 'agent');
        return;
      }
      // status === 'missing' — fall through to fetch clients and show picker.
    }

    // Fetch client list from ASL.
    if (!project?.auxiliaryServiceUrl) {
      void vscode.window.showErrorMessage(vscode.l10n.t('Auxiliary service URL not configured. Please set the Auxiliary Service URL in Construct settings.'));
      return;
    }
    const aslUrl = project.auxiliaryServiceUrl;
    try {
      const resp = await aslFetch(`${aslUrl}/tenancy/clients`);
      if (resp.ok) {
        const data = (await resp.json()) as {
          clients?: Array<{ client_id: string; client_name: string }>;
        };
        this._pendingClients = data.clients ?? [];
      }
    } catch {
      this._pendingClients = [];
    }

    if (this._pendingClients.length === 0) {
      return;
    }

    const firstName = this.keycloakAuth
      ? await this.keycloakAuth.getFirstName()
      : 'Consultant';

    const clientsJson = JSON.stringify(
      this._pendingClients.map((c) => ({ value: c.client_id, label: c.client_name }))
    );
    const signInText = `[SIGN_IN_CONTEXT] user_name=${firstName}, available_clients=${clientsJson}`;

    this._selectionState = 'picker';
    void this.getCoordinator().handleSilentTurn(signInText, 'agent');
  }

  /**
   * Handles BUTTON_GROUP clicks during the two-phase client selection flow.
   *
   * Phase 1 (state=picker):  user clicks a client name.
   *   → store tentative choice, move to 'confirming', fire [CONFIRM_CONTEXT] silent turn.
   *
   * Phase 2 (state=confirming): user clicks YES or NO.
   *   YES → write .rai/.tenant, fetch scope token, fire silent 'hi'.
   *   NO  → clear tentative choice, move back to 'picker', re-fire [SIGN_IN_CONTEXT].
   */
  private async _handleClientPickerSendPrompt(label: string): Promise<void> {
    // ── Confirming state: user clicked YES or NO ──────────────────────────────
    if (this._selectionState === 'confirming') {
      if (label.toUpperCase() === 'YES') {
        const client = this._pendingConfirmClient!;
        this._selectionState = 'idle';
        this._pendingConfirmClient = null;
        this._pendingClients = [];

        if (!this.workspaceFolder) return;
        const repo = new VsCodeProjectRepository(this.workspaceFolder, this.workspaceState);
        const project = await readProject(repo);
        if (!project?.projectHash) return;

        // Only now write the binding — user has confirmed their choice.
        await writeTenantBinding(repo, client.client_id, client.client_name, project.projectHash);
        if (this.keycloakAuth) {
          await this.keycloakAuth.fetchAndCacheScopeToken(client.client_id);
        }
        // Notify the webview so the client badge appears immediately.
        this.post({ type: 'clientName', name: client.client_name });
        void this.getCoordinator().handleSilentTurn('hi', 'agent');
      } else {
        // NO — return to picker; re-show the client list via IH.
        this._selectionState = 'picker';
        this._pendingConfirmClient = null;
        const firstName = this.keycloakAuth
          ? await this.keycloakAuth.getFirstName()
          : 'Consultant';
        const clientsJson = JSON.stringify(
          this._pendingClients.map((c) => ({ value: c.client_id, label: c.client_name }))
        );
        void this.getCoordinator().handleSilentTurn(
          `[SIGN_IN_CONTEXT] user_name=${firstName}, available_clients=${clientsJson}`,
          'agent'
        );
      }
      return;
    }

    // ── Picker state: user clicked a client button ────────────────────────────
    const client = this._pendingClients.find((c) => c.client_name === label);
    if (!client) {
      // User typed freetext instead of clicking a button (e.g. a client name that
      // isn't in their list, or a journey request). Re-fire [SIGN_IN_CONTEXT] with
      // the freetext included so IH can acknowledge what they typed and re-present
      // the picker. The conversation cannot proceed without a client selection.
      const firstName = this.keycloakAuth
        ? await this.keycloakAuth.getFirstName()
        : 'Consultant';
      const clientsJson = JSON.stringify(
        this._pendingClients.map((c) => ({ value: c.client_id, label: c.client_name }))
      );
      void this.getCoordinator().handleSilentTurn(
        `[SIGN_IN_CONTEXT] user_name=${firstName}, available_clients=${clientsJson}, freetext_attempt=${label}`,
        'agent'
      );
      return;
    }

    this._pendingConfirmClient = client;
    this._selectionState = 'confirming';

    const firstName = this.keycloakAuth
      ? await this.keycloakAuth.getFirstName()
      : 'Consultant';
    void this.getCoordinator().handleSilentTurn(
      `[CONFIRM_CONTEXT] user_name=${firstName}, selected_client=${client.client_name}`,
      'agent'
    );
  }

  /**
   * Deletes .rai/.tenant and re-runs the sign-in flow so the picker reappears.
   * Called by the "Construct: Reset Client Binding" command.
   */
  async resetClientBinding(): Promise<void> {
    if (!this.workspaceFolder) {
      return;
    }
    const repo = new VsCodeProjectRepository(this.workspaceFolder, this.workspaceState);
    await resetTenantBinding(repo);
    // Reset selection state so the picker flow starts clean.
    this._selectionState = 'idle';
    this._pendingConfirmClient = null;
    this._pendingClients = [];
    // Clear cached scope token so IH no longer sees a client context.
    if (this.keycloakAuth) {
      await this.keycloakAuth.fetchAndCacheScopeToken(''); // clears cached token
    }
    await this._runSignInFlow();
  }

  private async gatherAndPostAgentContext(): Promise<void> {
    const workspace: WorkspaceFiles = {
      async findFiles(pattern, maxResults) {
        const uris = await vscode.workspace.findFiles(pattern, null, maxResults);
        return uris.map((uri) => ({
          uri: uri.toString(),
          relativePath: vscode.workspace.asRelativePath(uri),
        }));
      },
      async readFile(uri) {
        const raw = await vscode.workspace.fs.readFile(vscode.Uri.parse(uri));
        return Buffer.from(raw).toString('utf-8');
      },
    };
    const context = await gatherAgentContext(workspace);
    this.post({ type: 'agentContextResult', context });
  }

  private post(message: ChatWebviewMessage): void {
    this.view?.webview.postMessage(message);
  }

  /**
   * Sends an `executionRunning` message to the chat webview, locking the input
   * while a Temporal execution is in progress (e.g. after VS Code restart).
   */
  notifyExecutionRunning(): void {
    this.post({ type: 'executionRunning' });
  }

  /**
   * Sends a `messageDone` to the chat webview, unlocking the input after a
   * restored Temporal execution stream completes.
   */
  notifyExecutionDone(): void {
    this.post({ type: 'messageDone' });
  }

  /**
   * Forwards a `journeyLifecycle` event to the chat webview so that the
   * thinking block phase status (Validating → Executing → Complete) stays in
   * sync when re-subscribing to an execution stream after VS Code restart or
   * after a pause/resume cycle.
   */
  postJourneyLifecycle(
    eventStatus: string,
    eventMessage: string,
    data: Record<string, unknown>
  ): void {
    this.post({ type: 'journeyLifecycle', eventStatus, eventMessage, data });
  }

  /**
   * Forwards a `stepStarted` event to the chat webview so that the thinking
   * block is updated with \"Executing Step N: name...\" when re-subscribing.
   */
  postStepStarted(stepNumber: number, stepName?: string): void {
    this.post({ type: 'stepStarted', stepNumber, ...(stepName ? { stepName } : {}) });
  }
}
