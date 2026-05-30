/**
 * Admin panel provider — editor-area panel for adaptive agent configuration.
 *
 * Opens when user clicks an Adaptive Agent node in the journey board.
 * Presents a validated form for configuring custom agent parameters.
 * Submits configuration to backend and closes panel on success.
 *
 * @module views/admin/provider
 */

import * as vscode from 'vscode';
import { getWebviewHtml } from '../webview-html';
import { adaptToAgentCard, validateAgentCard } from './agentCardAdapter';

/** View type identifier for the Admin panel (used in serializer registration). */
export const ADMIN_VIEW_TYPE = 'construct.admin';

/** Display title shown in the panel tab. */
const ADMIN_PANEL_TITLE = 'Construct Admin';

/** Singleton panel instance — only one admin panel open at a time. */
let currentPanel: vscode.WebviewPanel | undefined = undefined;

/** Pending message handler callback — set when panel is waiting for config submission. */
let pendingSubmitHandler:
  | ((config: Record<string, unknown>) => void | Promise<void>)
  | undefined = undefined;

/**
 * Creates or reveals the Admin webview panel in the editor area.
 *
 * @param extensionUri - Extension root URI for webview assets
 * @param nodeId - Journey node ID
 * @param nodeData - Node data containing agentMapping and workflow context
 * @param onSubmit - Callback invoked when user submits the form
 * @returns The WebviewPanel
 */
export function createAdminPanel(
  extensionUri: vscode.Uri,
  nodeId: string,
  nodeData: Record<string, unknown>,
  onSubmit: (config: Record<string, unknown>) => void | Promise<void>
): vscode.WebviewPanel {
  console.log('[AdminPanel] createAdminPanel called with:', { nodeId, nodeData });
  
  // Reveal existing panel if already open
  if (currentPanel) {
    console.log('[AdminPanel] Revealing existing panel');
    currentPanel.reveal(vscode.ViewColumn.One);
    pendingSubmitHandler = onSubmit;
    return currentPanel;
  }

  console.log('[AdminPanel] Creating new panel');
  const panel = vscode.window.createWebviewPanel(
    ADMIN_VIEW_TYPE,
    ADMIN_PANEL_TITLE,
    vscode.ViewColumn.One,
    {
      enableScripts: true,
      localResourceRoots: [extensionUri],
      retainContextWhenHidden: true,
    }
  );

  currentPanel = panel;
  pendingSubmitHandler = onSubmit;

  void setupAdminWebview(panel, extensionUri, nodeId, nodeData);

  panel.onDidDispose(() => {
    currentPanel = undefined;
    pendingSubmitHandler = undefined;
  });

  return panel;
}

/**
 * Configures the Admin webview: loads HTML, sends init data, wires message handlers.
 * @internal
 */
async function setupAdminWebview(
  panel: vscode.WebviewPanel,
  extensionUri: vscode.Uri,
  nodeId: string,
  nodeData: Record<string, unknown>
): Promise<void> {
  console.log('[AdminPanel] Setting up webview HTML');
  panel.webview.html = await getWebviewHtml(panel.webview, extensionUri, 'admin');
  console.log('[AdminPanel] Webview HTML set');

  const handlers: Record<
    string,
    ((msg: Record<string, unknown>) => void | Promise<void>) | undefined
  > = {
    ready: () => {
      console.log('[AdminPanel] Webview ready');
      // No template loading - wizard UI is self-contained
    },
    submitAdaptiveAgentConfig: async (msg) => {
      const simpleConfig = msg.config as Record<string, unknown>;
      console.log('[AdminPanel] Received simple config:', simpleConfig);
      
      try {
        // Transform simple user input into complete AgentCard
        const fullAgentCard = adaptToAgentCard(simpleConfig as any);
        console.log('[AdminPanel] Generated full AgentCard:', fullAgentCard);
        
        // Validate the generated AgentCard
        const validation = validateAgentCard(fullAgentCard);
        if (!validation.valid) {
          console.error('[AdminPanel] Validation failed:', validation.errors);
          panel.webview.postMessage({
            type: 'error',
            errors: validation.errors,
          });
          return;
        }
        
        // Submit the enriched config to backend
        if (pendingSubmitHandler) {
          await pendingSubmitHandler(fullAgentCard as unknown as Record<string, unknown>);
          // Close panel after successful submission
          panel.dispose();
        }
      } catch (error) {
        console.error('[AdminPanel] Error processing config:', error);
        panel.webview.postMessage({
          type: 'error',
          errors: [error instanceof Error ? error.message : 'Unknown error occurred'],
        });
      }
    },
  };

  panel.webview.onDidReceiveMessage(async (message) => {
    await handlers[message.type]?.(message);
  });
}

/**
 * Restores Admin panels across window reloads.
 *
 * Re-wires the webview message handlers when a serialized panel is restored.
 */
export class AdminPanelSerializer implements vscode.WebviewPanelSerializer {
  constructor(private readonly extensionUri: vscode.Uri) {}

  /**
   * Called when VS Code restores a previously serialized Admin panel.
   *
   * Configures the webview and sets up message handlers.
   */
  async deserializeWebviewPanel(webviewPanel: vscode.WebviewPanel): Promise<void> {
    currentPanel = webviewPanel;
    webviewPanel.webview.options = {
      enableScripts: true,
      localResourceRoots: [this.extensionUri],
    };

    // Set up handlers without initial data (will be provided when command executes)
    webviewPanel.webview.html = await getWebviewHtml(
      webviewPanel.webview,
      this.extensionUri,
      'admin'
    );

    webviewPanel.webview.onDidReceiveMessage(async (message) => {
      if (message.type === 'submitAdaptiveAgentConfig' && pendingSubmitHandler) {
        await pendingSubmitHandler(message.config as Record<string, unknown>);
        webviewPanel.dispose();
      }
    });

    webviewPanel.onDidDispose(() => {
      currentPanel = undefined;
      pendingSubmitHandler = undefined;
    });
  }
}
