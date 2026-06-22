/**
 * Startup behavior when the extension activates with no open editors.
 * @module host/startup
 */

import * as vscode from 'vscode';
import { readProject } from '../project/manager';
import { WELCOME_FILE } from '../project/schema';
import { VsCodeProjectRepository } from '../project/vscode-repository';
import { createHomePanel } from '../views/home/provider';

/**
 * Initial delay (ms) before closing Cursor/Copilot sidebar panels.
 * Short enough to fire quickly, but long enough for the VS Code window to settle.
 */
const CLOSE_DELAY_MS = 200;

/**
 * Second-pass delay (ms) to catch panels that open late (e.g. Cursor chat
 * sometimes opens after the initial sidebar close).
 */
const CLOSE_RETRY_DELAY_MS = 600;

/** VS Code commands executed to dismiss sidebars and auxiliary bar on startup. */
const CLOSE_PANEL_COMMANDS = [
  'workbench.action.closeSidebar',
  'workbench.action.closeSecondarySideBar',
  'workbench.action.closeAuxiliaryBar',
] as const;

/**
 * Returns `true` when at least one editor tab is visible in the active tab group.
 * Used to skip startup behavior when the user already has content open.
 * @internal
 */
function hasOpenEditors(): boolean {
  return vscode.window.tabGroups.activeTabGroup.activeTab !== undefined;
}

function openHome(extensionUri: vscode.Uri, globalState: vscode.Memento): void {
  createHomePanel(extensionUri, globalState);
}

/**
 * Runs startup behavior when no editors are visible.
 * When a workspace folder exists: opens WELCOME.md in preview if present, or opens chat when a Construct project exists (but not both — welcome takes priority to avoid the sidebar opening over the preview).
 * Otherwise: opens the Home panel.
 * Closes Cursor/Copilot (secondary sidebar) and auxiliary bar after a short delay.
 *
 * @param extensionUri - Extension root URI for webview assets
 * @param globalState - Memento for recent projects persistence
 * @param workspaceFolder - Current workspace folder (undefined if no folder open)
 * @param openChat - Callback to open chat panel (called when project exists)
 * @param workspaceState - Per-workspace Memento for reading project config
 */
export function runStartupBehavior(
  extensionUri: vscode.Uri,
  globalState: vscode.Memento,
  workspaceFolder: vscode.Uri | undefined,
  openChat?: () => void,
  workspaceState?: vscode.Memento
): void {
  // Always close the secondary sidebar (Copilot / Cursor) and auxiliary bar on
  // startup — even when editors are already restored from the previous session.
  // Only the secondary sidebar and auxiliary bar are closed; the primary sidebar
  // (Construct chat) is left untouched.
  const closeSecondaryPanels = () => {
    void vscode.commands.executeCommand('workbench.action.closeSecondarySideBar');
    void vscode.commands.executeCommand('workbench.action.closeAuxiliaryBar');
  };
  setTimeout(closeSecondaryPanels, CLOSE_DELAY_MS);
  setTimeout(closeSecondaryPanels, CLOSE_RETRY_DELAY_MS);

  if (hasOpenEditors()) {
    // In hosted mode, always open the chat panel regardless of restored tabs.
    const hostedCfg = vscode.workspace.getConfiguration('construct.hostedMode');
    if (hostedCfg.get<string>('backendUrl', '') && openChat) {
      openChat();
    }
    return;
  }

  const openWelcomeOrHomeOrChat = async (): Promise<void> => {
    if (!workspaceFolder) {
      openHome(extensionUri, globalState);
      return;
    }

    // Hosted mode: show WELCOME.md in preview on first boot (it is written by
    // createProject() during activation). On subsequent boots the file still
    // exists but the user has already seen it — fall through to the normal
    // welcome-or-chat logic below which handles both cases correctly.

    const welcomeUri = vscode.Uri.joinPath(workspaceFolder, WELCOME_FILE);
    let welcomeExists = false;
    try {
      await vscode.workspace.fs.stat(welcomeUri);
      welcomeExists = true;
      await vscode.commands.executeCommand('markdown.showPreview', welcomeUri);
    } catch {
      // WELCOME.md not found — fall through
    }
    try {
      const repo = new VsCodeProjectRepository(workspaceFolder, workspaceState);
      const project = await readProject(repo);
      if (project && openChat && !welcomeExists) {
        openChat();
        return;
      }
    } catch {
      // Fall through to Home if no project
    }
    if (!welcomeExists) {
      openHome(extensionUri, globalState);
    }
  };

  void openWelcomeOrHomeOrChat();
}
