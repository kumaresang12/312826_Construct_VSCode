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
    ready: () => {
      if (isHostedMode()) {
        void sendHostedProjects(webview, globalState);
      } else {
        sendRecentProjects(webview, globalState);
      }
    },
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

/** Default Integration Hub URL for new projects (desktop mode). */
const DEFAULT_BACKEND_URL = 'https://dev01.riai-le.accenture.com/riai/integration-hub-v3';

/** Default ASL URL for new projects (desktop mode). */
const DEFAULT_ASL_URL = 'https://dev01.riai-le.accenture.com/riai/construct-auxiliary-services';

/** Returns true when the extension is running inside a hosted (code-server/Docker) deployment. */
function isHostedMode(): boolean {
  return !!vscode.workspace.getConfiguration('construct.hostedMode').get<string>('backendUrl', '');
}

/**
 * Derives the "projects root" directory for hosted mode.
 *
 * - If the current workspace folder contains a WELCOME.md it is already a
 *   project sub-folder; return its parent (the volume root).
 * - Otherwise the current workspace folder IS the root, use it directly.
 */
async function getHostedProjectsRoot(): Promise<vscode.Uri | undefined> {
  const folder = vscode.workspace.workspaceFolders?.[0]?.uri;
  if (!folder) {
    return undefined;
  }
  try {
    await vscode.workspace.fs.stat(vscode.Uri.joinPath(folder, 'WELCOME.md'));
    // Inside a project sub-folder — go up one level to the volume root.
    return vscode.Uri.joinPath(folder, '..');
  } catch {
    // No WELCOME.md — we are at the volume root.
    return folder;
  }
}

/**
 * Copies the current hosted-mode settings into a sub-folder's .vscode/settings.json
 * so the extension works correctly after vscode.openFolder switches into that folder.
 */
async function seedHostedSettings(projectFolder: vscode.Uri, projectName: string): Promise<void> {
  const settingsDir = vscode.Uri.joinPath(projectFolder, '.vscode');
  try {
    await vscode.workspace.fs.stat(settingsDir);
  } catch {
    await vscode.workspace.fs.createDirectory(settingsDir);
  }
  const hostedCfg = vscode.workspace.getConfiguration('construct.hostedMode');
  const constructCfg = vscode.workspace.getConfiguration('construct');
  const settings: Record<string, unknown> = {
    'construct.hostedMode.backendUrl': hostedCfg.get<string>('backendUrl', ''),
    'construct.hostedMode.auxiliaryServiceUrl': hostedCfg.get<string>('auxiliaryServiceUrl', ''),
    'construct.hostedMode.projectName': projectName,
    'construct.authMode': constructCfg.get<string>('authMode', 'keycloak'),
    'security.workspace.trust.enabled': false,
    'workbench.startupEditor': 'none',
  };
  const apiKey = constructCfg.get<string>('apiKey', '');
  if (apiKey) {
    settings['construct.apiKey'] = apiKey;
  }
  await vscode.workspace.fs.writeFile(
    vscode.Uri.joinPath(settingsDir, 'settings.json'),
    Buffer.from(JSON.stringify(settings, null, 2))
  );
}

/**
 * Sends the projects list to the webview in hosted mode.
 *
 * Combines globalState recents with a filesystem scan of the volume root so
 * projects created in previous sessions (e.g. after a globalState wipe) still
 * appear in the list.
 */
async function sendHostedProjects(webview: vscode.Webview, globalState: vscode.Memento): Promise<void> {
  const recents = getRecentProjects(globalState);
  const root = await getHostedProjectsRoot();
  if (root) {
    try {
      const entries = await vscode.workspace.fs.readDirectory(root);
      const hostedBackendUrl = vscode.workspace.getConfiguration('construct.hostedMode').get<string>('backendUrl', '');
      for (const [entryName, entryType] of entries) {
        if (entryType !== vscode.FileType.Directory || entryName.startsWith('.')) {
          continue;
        }
        const subFolder = vscode.Uri.joinPath(root, entryName);
        const subFolderStr = subFolder.toString();
        if (recents.some((r) => r.folderUri === subFolderStr)) {
          continue; // already in list
        }
        try {
          // Only treat sub-folders with WELCOME.md as Construct projects.
          await vscode.workspace.fs.stat(vscode.Uri.joinPath(subFolder, 'WELCOME.md'));
          recents.push({
            name: entryName,
            folderUri: subFolderStr,
            backendUrl: hostedBackendUrl,
            lastOpened: new Date().toISOString(),
          });
        } catch {
          // Not a Construct project — skip.
        }
      }
    } catch {
      // Scan failed — fall back to recents only.
    }
  }
  webview.postMessage({ type: 'init', recentProjects: recents });
}

/** Handles createProject message: folder picker (desktop) or sub-folder creation (hosted). */
async function handleCreateProject(
  extensionUri: vscode.Uri,
  globalState: vscode.Memento,
  name: string
): Promise<void> {
  if (isHostedMode()) {
    // Hosted mode: auto-create a sub-folder under the volume root — no folder picker needed.
    const root = await getHostedProjectsRoot();
    if (!root) {
      return;
    }
    // Sanitize the project name into a filesystem-safe slug.
    const slug = name.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
    if (!slug) {
      return;
    }
    const projectFolder = vscode.Uri.joinPath(root, slug);
    await vscode.workspace.fs.createDirectory(projectFolder);

    // Seed .vscode/settings.json so the extension has backend URLs after openFolder.
    await seedHostedSettings(projectFolder, name);

    const welcomeUri = vscode.Uri.joinPath(extensionUri, 'resources/WELCOME.md');
    const welcomeContent = Buffer.from(await vscode.workspace.fs.readFile(welcomeUri)).toString();
    const hostedCfg = vscode.workspace.getConfiguration('construct.hostedMode');
    const backendUrl = hostedCfg.get<string>('backendUrl', '');
    const aslUrl = hostedCfg.get<string>('auxiliaryServiceUrl', '');

    // Repo only used for writeWelcomeFile + initGitRepo — no workspaceState needed here.
    const repo = new VsCodeProjectRepository(projectFolder);
    const config = await createProject(repo, name, backendUrl, welcomeContent, aslUrl);

    // Stage config in globalState so the new workspace's activate() can claim it.
    const pending: PendingProjectConfig = { folderUri: projectFolder.toString(), config };
    await globalState.update(PENDING_PROJECT_CONFIG_KEY, pending);
    await trackProject(globalState, name, projectFolder.toString(), backendUrl);
    vscode.commands.executeCommand('vscode.openFolder', projectFolder);
    return;
  }

  // Desktop mode: show native folder picker.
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
  if (isHostedMode()) {
    await sendHostedProjects(webview, globalState);
  } else {
    sendRecentProjects(webview, globalState);
  }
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
