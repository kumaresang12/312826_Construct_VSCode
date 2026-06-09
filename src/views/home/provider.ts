/**
 * Home webview provider — editor-area panel for project creation and recent projects.
 *
 * Uses `WebviewPanel` with a serializer so the panel persists across window reloads.
 * Communicates with the React webview via `postMessage` for init data and user actions.
 *
 * @module views/home/provider
 */

import * as vscode from 'vscode';
import { createProject } from '../../project/manager';
import { getRecentProjects, removeProject, trackProject } from '../../project/recent-projects';
import { VsCodeProjectRepository } from '../../project/vscode-repository';
import { PENDING_PROJECT_CONFIG_KEY, type PendingProjectConfig } from '../../project/schema';
import { getWebviewHtml } from '../webview-html';

/** View type identifier for the Home panel (used in serializer registration). */
export const HOME_VIEW_TYPE = 'construct.home';

/** Display title shown in the panel tab. */
const HOME_PANEL_TITLE = 'Construct Home';

/**
 * Creates and configures a Home webview panel in the editor area.
 *
 * @param extensionUri - Extension root URI for webview assets
 * @param globalState - Memento for recent projects persistence
 * @param viewColumn - Target editor column (default: One)
 * @returns The created WebviewPanel
 */
export function createHomePanel(
  extensionUri: vscode.Uri,
  globalState: vscode.Memento,
  viewColumn: vscode.ViewColumn = vscode.ViewColumn.One
): vscode.WebviewPanel {
  const panel = vscode.window.createWebviewPanel(HOME_VIEW_TYPE, HOME_PANEL_TITLE, viewColumn, {
    enableScripts: true,
    localResourceRoots: [extensionUri],
  });

  void setupHomeWebview(panel.webview, extensionUri, globalState);
  return panel;
}

/**
 * Configures the Home webview: loads HTML, wires message handlers.
 * @internal
 */
async function setupHomeWebview(
  webview: vscode.Webview,
  extensionUri: vscode.Uri,
  globalState: vscode.Memento
): Promise<void> {
  webview.html = await getWebviewHtml(webview, extensionUri, 'home', vscode.l10n.bundle);

  const handlers: Record<
    string,
    ((msg: Record<string, unknown>) => void | Promise<void>) | undefined
  > = {
    ready: () => sendRecentProjects(webview, globalState),
    createProject: (msg) => handleCreateProject(extensionUri, globalState, msg.name as string),
    openProject: (msg) => handleOpenProject(globalState, msg.folderUri as string),
    removeProject: (msg) => handleRemoveProject(webview, globalState, msg.folderUri as string),
  };
  webview.onDidReceiveMessage(async (message) => {
    await handlers[message.type]?.(message);
  });
}

/** Sends init message with recent projects to the webview. */
function sendRecentProjects(webview: vscode.Webview, globalState: vscode.Memento): void {
  webview.postMessage({
    type: 'init',
    recentProjects: getRecentProjects(globalState),
  });
}

/** Default Integration Hub URL for new projects. */
const DEFAULT_BACKEND_URL = 'https://dev01.riai-le.accenture.com/riai/integration-hub-v3';

/** Default ASL URL for new projects (until officially deployed). */
const DEFAULT_ASL_URL = 'https://dev01.riai-le.accenture.com/riai/construct-auxiliary-services';

/** Handles createProject message: folder picker, create, stage pending config, track, open. */
async function handleCreateProject(
  extensionUri: vscode.Uri,
  globalState: vscode.Memento,
  name: string
): Promise<void> {
  const folders = await vscode.window.showOpenDialog({
    canSelectFolders: true,
    canSelectFiles: false,
    openLabel: 'Select Project Folder',
  });
  if (!folders?.[0]) {
    return;
  }
  const welcomeUri = vscode.Uri.joinPath(extensionUri, 'resources/WELCOME.md');
  const welcomeContent = Buffer.from(await vscode.workspace.fs.readFile(welcomeUri)).toString();
  // Repo only used for writeWelcomeFile + initGitRepo — no workspaceState needed.
  const repo = new VsCodeProjectRepository(folders[0]);
  const config = await createProject(repo, name, DEFAULT_BACKEND_URL, welcomeContent, DEFAULT_ASL_URL);
  // Stage the config in globalState so the new workspace's activate() can claim it.
  const pending: PendingProjectConfig = { folderUri: folders[0].toString(), config };
  await globalState.update(PENDING_PROJECT_CONFIG_KEY, pending);
  await trackProject(globalState, name, folders[0].toString(), DEFAULT_BACKEND_URL);
  vscode.commands.executeCommand('vscode.openFolder', folders[0]);
}

/** Handles openProject message: track and open folder. */
async function handleOpenProject(globalState: vscode.Memento, folderUri: string): Promise<void> {
  const uri = vscode.Uri.parse(folderUri);
  const project = getRecentProjects(globalState).find((p) => p.folderUri === folderUri);
  if (project) {
    await trackProject(globalState, project.name, folderUri, project.backendUrl);
  }
  vscode.commands.executeCommand('vscode.openFolder', uri);
}

/** Handles removeProject message: remove from recents and refresh webview. */
async function handleRemoveProject(
  webview: vscode.Webview,
  globalState: vscode.Memento,
  folderUri: string
): Promise<void> {
  await removeProject(globalState, folderUri);
  sendRecentProjects(webview, globalState);
}

/**
 * Restores Home panels across window reloads.
 *
 * Re-wires the webview message handlers when a serialized panel is restored.
 */
export class HomePanelSerializer implements vscode.WebviewPanelSerializer {
  constructor(
    private readonly extensionUri: vscode.Uri,
    private readonly globalState: vscode.Memento
  ) {}

  /**
   * Called when VS Code restores a previously serialized Home panel.
   *
   * Configures the webview and sets up message handlers.
   */
  async deserializeWebviewPanel(webviewPanel: vscode.WebviewPanel): Promise<void> {
    webviewPanel.webview.options = {
      enableScripts: true,
      localResourceRoots: [this.extensionUri],
    };
    await setupHomeWebview(webviewPanel.webview, this.extensionUri, this.globalState);
  }
}
