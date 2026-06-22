/**
 * Construct extension entry point.
 * Wires domain modules (project, chat, transport, tools, MCP) with VSCode APIs.
 * @module extension
 */

import * as vscode from 'vscode';
import { KeycloakAuthProvider } from './auth/keycloakAuth';
import { CONSTRUCT_SKILLS } from './brain/skills';
import { registerCommands } from './commands/registry';
import { SUBSCRIBE_EXECUTION_STREAM_CMD } from './commands/ids';
import { createChatComposition } from './host/chat-composition';
import { CLIENT_PURPOSE_CHAT, resolveWorkspaceClient } from './host/runtime';
import { runStartupBehavior } from './host/startup';
import type { McpServerConfig } from './mcp/types';
import { readProject, createProject } from './project/manager';
import { computeProjectHash } from './project/hash';
import { trackProject } from './project/recent-projects';
import { VsCodeProjectRepository } from './project/vscode-repository';
import { PENDING_PROJECT_CONFIG_KEY, type PendingProjectConfig } from './project/schema';
import { configureHubFetch, hubFetch } from './transport/hub-fetch';
import { configureAslFetch } from './transport/asl-fetch';
import { toErrorMessage } from './util/errors';
import { BoardEditorProvider, PlanEditorProvider } from './views/board/provider';
import { CHAT_VIEW_TYPE } from './views/chat/view-provider';
import { EXTENSIONS_VIEW_TYPE, ExtensionsViewProvider } from './views/extensions/provider';
import { HOME_VIEW_TYPE, HomePanelSerializer } from './views/home/provider';
import { JourneyEditorProvider } from './views/journey/provider';
import { FileTreeProvider } from './views/tree/provider';

/** Output channel name for MCP connection and server logs. */
const MCP_LOG_CHANNEL = vscode.l10n.t('Construct MCP');

/**
 * Registers the journey editor provider for `.journey` files.
 *
 * @param extensionUri - Extension root URI for webview assets
 * @returns Disposables for the registered provider
 */
function registerJourneyProviders(extensionUri: vscode.Uri): {
  disposables: vscode.Disposable[];
  boardProvider: BoardEditorProvider;
} {
  const boardProvider = new BoardEditorProvider(extensionUri);
  return {
    disposables: [
      vscode.window.registerCustomEditorProvider(
        JourneyEditorProvider.viewType,
        new JourneyEditorProvider(extensionUri)
      ),
      vscode.window.registerCustomEditorProvider(BoardEditorProvider.viewType, boardProvider),
      vscode.window.registerCustomEditorProvider(
        PlanEditorProvider.viewType,
        new PlanEditorProvider(extensionUri),
        { webviewOptions: { retainContextWhenHidden: true } },
      ),
    ],
    boardProvider,
  };
}

const MAX_REGISTRATION_RETRIES = 5;
const REGISTRATION_BASE_DELAY_MS = 2000;
const REGISTRATION_MAX_DELAY_MS = 30_000;

/**
 * Register Construct skills on the Integration Hub so the routing system
 * can inject them into agent prompts.
 *
 * Retries with exponential backoff so Construct can activate before the Hub
 * is available.
 */
async function registerSkillsOnHub(
  backendUrl: string,
  logChannel: vscode.OutputChannel
): Promise<void> {
  let delay = REGISTRATION_BASE_DELAY_MS;

  for (let attempt = 1; attempt <= MAX_REGISTRATION_RETRIES; attempt++) {
    try {
      const resp = await hubFetch(`${backendUrl}/providers/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'construct', skills: CONSTRUCT_SKILLS }),
      });
      if (resp.ok) {
        logChannel.appendLine('Registered Construct skills on Integration Hub');
        return;
      }
      logChannel.appendLine(
        `Hub registration attempt ${attempt}/${MAX_REGISTRATION_RETRIES} failed: ${resp.status} ${(await resp.text()).slice(0, 200)}`
      );
    } catch (error) {
      logChannel.appendLine(
        `Hub unreachable (attempt ${attempt}/${MAX_REGISTRATION_RETRIES}): ${toErrorMessage(error)}`
      );
    }
    if (attempt < MAX_REGISTRATION_RETRIES) {
      await new Promise((r) => setTimeout(r, delay));
      delay = Math.min(delay * 2, REGISTRATION_MAX_DELAY_MS);
    }
  }
}

/**
 * Activates the Construct extension.
 *
 * Wires together all domain modules:
 * - Registers the Home panel, Chat panels, Journey editor, and File Tree providers
 * - Sets up commands for project creation, home panel, and API key management
 * - Creates the MCP client manager with host callbacks and connects to configured servers
 * - Opens the chat panel when a Construct project exists and no editors are visible
 *
 * @param context - Extension context providing subscriptions, secrets, and global state
 */
export function activate(context: vscode.ExtensionContext): void {
  const extensionUri = context.extensionUri;
  const workspaceFolder = vscode.workspace.workspaceFolders?.[0]?.uri;

  const logChannel = vscode.window.createOutputChannel(MCP_LOG_CHANNEL, {
    log: true,
  });

  // Create the Keycloak auth provider.  It is purely a token cache at this
  // point — login is triggered lazily in the async init block below.
  const keycloakAuth = new KeycloakAuthProvider(context.secrets);

  // Configure hubFetch synchronously so auth-mode and provider reference are
  // available immediately — without this, fetchAvailableModels can fire after
  // SSO resolves but before configureHubFetch is called, causing a 401.
  const syncAuthMode = vscode.workspace
    .getConfiguration('construct')
    .get<string>('authMode', 'keycloak');
  configureHubFetch(syncAuthMode === 'keycloak' ? 'keycloak' : 'apiKey', keycloakAuth, context.secrets);

  // Read hosted-mode backend URL at activation time so it's available
  // in async webview callbacks even when workspace settings aren't yet
  // accessible via getConfiguration() (e.g. timing race in code-server).
  const syncHostedBackendUrl = vscode.workspace
    .getConfiguration('construct.hostedMode')
    .get<string>('backendUrl', '');

  const getClient = async () =>
    resolveWorkspaceClient(context, workspaceFolder, CLIENT_PURPOSE_CHAT, keycloakAuth);

  // Supplies auth headers to every MCP HTTP request. Called lazily per-request
  // so tokens are refreshed transparently without reconnecting.
  const getAuthHeaders = async (): Promise<Record<string, string>> => {
    const authMode = vscode.workspace
      .getConfiguration('construct')
      .get<string>('authMode', 'keycloak');
    const tenantHeader = { 'tenant-id': 'ihtenant1' };
    if (authMode === 'keycloak') {
      // Use the IH-scoped OBO token — same as hubFetch.
      // getExchangedToken fetches from ASL on first call then caches in SecretStorage.
      const ihToken = await keycloakAuth.getExchangedToken('integration-hub-backend-core');
      const scopeToken = await keycloakAuth.getScopeToken();
      const scopeHeader: Record<string, string> = scopeToken ? { 'X-Scope-Token': `Bearer ${scopeToken}` } : {};
      if (ihToken) {
        return { ...tenantHeader, ...scopeHeader, Authorization: `Bearer ${ihToken}` };
      }
    }
    return { ...tenantHeader };
  };

  const { chatViewProvider, mcpManager, executionWatcher, subscribeToExecution } = createChatComposition(
    extensionUri,
    workspaceFolder,
    getClient,
    context,
    logChannel,
    getAuthHeaders,
    keycloakAuth,
    syncAuthMode,
    syncHostedBackendUrl
  );

  const treeProvider = new FileTreeProvider(workspaceFolder);
  const extensionsViewProvider = new ExtensionsViewProvider(extensionUri);

  const { disposables: journeyDisposables, boardProvider } = registerJourneyProviders(extensionUri);

  registerCommands(context, chatViewProvider, extensionsViewProvider, keycloakAuth, boardProvider);

  // Register the execution stream subscription command so the board can re-subscribe
  // to step lifecycle events after a pause/resume cycle.
  context.subscriptions.push(
    vscode.commands.registerCommand(SUBSCRIBE_EXECUTION_STREAM_CMD, (workflowId: string) => {
      subscribeToExecution(workflowId);
    })
  );

  context.subscriptions.push(
    logChannel,
    executionWatcher,
    { dispose: () => void mcpManager.disconnectAll() },
    vscode.workspace.onDidChangeWorkspaceFolders(() => {
      void mcpManager.notifyRootsChanged();
    }),
    // Route vscode://accenture.construct/auth/callback back to the auth provider.
    vscode.window.registerUriHandler({
      handleUri(uri: vscode.Uri) {
        logChannel.appendLine(`[Auth] URI handler received: ${uri.toString()}`);
        if (uri.path === '/auth/callback') {
          keycloakAuth.handleCallback(uri);
        }
      },
    }),
    vscode.window.registerWebviewPanelSerializer(
      HOME_VIEW_TYPE,
      new HomePanelSerializer(extensionUri, context.globalState)
    ),
    vscode.window.registerWebviewViewProvider(EXTENSIONS_VIEW_TYPE, extensionsViewProvider),
    vscode.window.registerWebviewViewProvider(CHAT_VIEW_TYPE, chatViewProvider),
    ...journeyDisposables,
    vscode.window.registerTreeDataProvider('construct.tree', treeProvider)
  );

  if (workspaceFolder) {
    void (async () => {
      try {
        const authMode = vscode.workspace
          .getConfiguration('construct')
          .get<string>('authMode', 'keycloak');

        configureHubFetch(
          authMode === 'keycloak' ? 'keycloak' : 'apiKey',
          authMode === 'keycloak' ? keycloakAuth : undefined,
          context.secrets
        );

        // In Keycloak mode, token validation and login are deferred to the
        // chat webview's sign-in welcome screen — no automatic login on startup.
        if (authMode === 'keycloak') {
          const token = await keycloakAuth.getValidToken();
          if (token) {
            logChannel.appendLine('[Auth] Existing valid token found — no login required.');
          } else {
            logChannel.appendLine('[Auth] No token — webview will prompt the user to sign in.');
          }
        }

        const repo = new VsCodeProjectRepository(workspaceFolder, context.workspaceState);

        // Activation handoff: if a pending config was staged during project creation
        // and it targets this workspace folder, claim it into workspaceState now.
        const pending = context.globalState.get<PendingProjectConfig>(PENDING_PROJECT_CONFIG_KEY);
        if (pending) {
          if (pending.folderUri === workspaceFolder.toString()) {
            await repo.writeConfig(pending.config);
            // Clear the pending config so it doesn't interfere with future activations.
            await context.globalState.update(PENDING_PROJECT_CONFIG_KEY, undefined);
          }
        }

        const project = await readProject(repo);

        // Hosted mode: if no project config exists in workspaceState, check
        // whether the workspace settings.json pre-seeds the backend URLs
        // (set by the Docker container's .vscode/settings.json). If so,
        // run real project initialisation — writes WELCOME.md, runs git init,
        // and persists the config in workspaceState via the volume so it
        // survives container restarts.
        if (!project) {
          const hostedCfg = vscode.workspace.getConfiguration('construct.hostedMode');
          const hostedBackendUrl = hostedCfg.get<string>('backendUrl', '');
          const hostedAslUrl = hostedCfg.get<string>('auxiliaryServiceUrl', '');
          if (hostedBackendUrl && hostedAslUrl) {
            const hostedProjectName = hostedCfg.get<string>('projectName', 'Hosted Workspace');
            try {
              const welcomeUri = vscode.Uri.joinPath(extensionUri, 'resources/WELCOME.md');
              const welcomeContent = Buffer.from(
                await vscode.workspace.fs.readFile(welcomeUri)
              ).toString();
              const autoConfig = await createProject(
                repo,
                hostedProjectName,
                hostedBackendUrl,
                welcomeContent,
                hostedAslUrl
              );
              await repo.writeConfig(autoConfig);
              logChannel.appendLine('[Construct] Hosted mode: initialised project (WELCOME.md + git init) from workspace settings.');
            } catch (initErr) {
              logChannel.appendLine(`[Construct] Hosted mode: project init failed (${toErrorMessage(initErr)}), falling back to config-only.`);
              // Fallback: at least persist the config so chat still works.
              const createdAt = new Date().toISOString();
              const fallbackConfig = {
                name: hostedProjectName,
                createdAt,
                backendUrl: hostedBackendUrl,
                auxiliaryServiceUrl: hostedAslUrl,
                projectHash: computeProjectHash(hostedProjectName, createdAt),
              };
              await repo.writeConfig(fallbackConfig);
            }
          }
        }

        const resolvedProject = project ?? await readProject(repo);
        if (resolvedProject) {
          // Wire ASL URL into the auth provider so it can reach the ASL for
          // token operations.  Must happen before any auth call.
          if (resolvedProject.auxiliaryServiceUrl) {
            keycloakAuth.setAslUrl(resolvedProject.auxiliaryServiceUrl);
            configureAslFetch(keycloakAuth);
          }

          trackProject(
            context.globalState,
            resolvedProject.name,
            workspaceFolder.toString(),
            resolvedProject.backendUrl
          );

          const hubMcpConfig: McpServerConfig = {
            name: 'hub',
            transport: 'http' as const,
            url: `${resolvedProject.backendUrl}/mcp`,
          };
          const allMcpConfigs = [hubMcpConfig, ...(resolvedProject.mcpServers ?? [])];
          const failures = await mcpManager.connectAll(allMcpConfigs);
          for (const { name, error } of failures) {
            logChannel.appendLine(`Failed to connect MCP server "${name}": ${error.message}`);
          }

          registerSkillsOnHub(resolvedProject.backendUrl, logChannel).catch(() => {});

          extensionsViewProvider.setBackendUrl(resolvedProject.backendUrl);
        }
      } catch (error) {
        logChannel.appendLine(`Failed to initialize workspace project: ${toErrorMessage(error)}`);
        void vscode.window.showErrorMessage(
          vscode.l10n.t('Construct: Failed to read project configuration — it may be corrupted. {0}', toErrorMessage(error))
        );
      }
    })();
  }

  runStartupBehavior(extensionUri, context.globalState, workspaceFolder, () =>
    chatViewProvider.reveal(), context.workspaceState
  );
}

/**
 * Deactivates the extension.
 * MCP cleanup is handled by the disposable in `context.subscriptions`.
 */
export function deactivate(): void {}
