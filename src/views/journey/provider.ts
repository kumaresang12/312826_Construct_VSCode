/**
 * Journey custom editor provider — renders `.journey` files as
 * interactive hierarchical graphs.
 *
 * Listens for document changes and forwards the updated JSON content to the
 * webview. The webview posts a `ready` message on mount to trigger the
 * initial data push.
 *
 * Action handling (prompt construction, node ID suggestion, dispatch) is
 * delegated to `journey/actions.ts`.
 *
 * @module views/journey/provider
 */

import * as vscode from "vscode";
import { BoardEditorProvider } from "../board/provider";
import { getWebviewHtml } from "../webview-html";
import {
  handleAddNodeRequest,
  handleAddUserRequest,
  handleExploreExtensionsRequest,
  handleMapAgentRequest,
  handleMapToolRequest,
  handleRemoveAgentMappingRequest,
  handleRemoveNodeRequest,
  handleRemoveToolMappingRequest,
  handleRemoveUserRequest,
  handleUpdateNodeRequest,
} from "../../journey/actions";

// Create output channel for debugging
const journeyLogChannel = vscode.window.createOutputChannel('Construct Journey');

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type JourneyMessageHandler = (document: vscode.TextDocument, msg: any) => void;

const JOURNEY_MESSAGE_HANDLERS: Record<string, JourneyMessageHandler> = {
  removeNodeRequest: handleRemoveNodeRequest,
  updateNodeRequest: handleUpdateNodeRequest,
  addNodeRequest: handleAddNodeRequest,
  mapAgentRequest: handleMapAgentRequest,
  removeAgentMappingRequest: handleRemoveAgentMappingRequest,
  mapToolRequest: handleMapToolRequest,
  removeToolMappingRequest: handleRemoveToolMappingRequest,
  addUserRequest: handleAddUserRequest,
  removeUserRequest: handleRemoveUserRequest,
  exploreExtensionsRequest: handleExploreExtensionsRequest,
  openAdminPanel: (document, msg) => {
    journeyLogChannel.appendLine('[JourneyProvider] openAdminPanel message received');
    journeyLogChannel.appendLine(`[JourneyProvider] nodeId: ${msg.nodeId}`);
    journeyLogChannel.appendLine(`[JourneyProvider] nodeData: ${JSON.stringify(msg.nodeData, null, 2)}`);
    vscode.commands.executeCommand('construct.openAdminPanel', msg.nodeId, msg.nodeData);
  },
};

/**
 * CustomTextEditorProvider for `*.journey` workflow files.
 *
 * Renders JSON content as an interactive hierarchical graph. Handles
 * add/remove/update node requests and configuration panel actions by
 * delegating to journey action handlers.
 */
export class JourneyEditorProvider implements vscode.CustomTextEditorProvider {
  /** View type registered in package.json contributes.customEditors. */
  public static readonly viewType = "construct.journey";

  constructor(private readonly extensionUri: vscode.Uri) {}

  /**
   * Resolves the custom editor for a journey document.
   *
   * @param document - The .journey text document
   * @param webviewPanel - Panel hosting the React Flow webview
   */
  async resolveCustomTextEditor(
    document: vscode.TextDocument,
    webviewPanel: vscode.WebviewPanel,
  ): Promise<void> {
    webviewPanel.webview.options = {
      enableScripts: true,
      localResourceRoots: [this.extensionUri],
    };

    webviewPanel.webview.html = await getWebviewHtml(
      webviewPanel.webview,
      this.extensionUri,
      "journey",
      vscode.l10n.bundle,
    );

    // Register this webview to receive auth broadcasts (sign-out/sign-in)
    BoardEditorProvider.registerWebview(webviewPanel.webview);

    const pushDocumentToWebview = () => {
      webviewPanel.webview.postMessage({
        type: "update",
        content: document.getText(),
      });
    };

    const docChange = vscode.workspace.onDidChangeTextDocument((e) => {
      if (e.document.uri.toString() === document.uri.toString()) {
        pushDocumentToWebview();
      }
    });

    const viewStateChange = webviewPanel.onDidChangeViewState(() => {
      if (webviewPanel.visible) {
        pushDocumentToWebview();
      }
    });

    webviewPanel.webview.onDidReceiveMessage((msg) => {
      journeyLogChannel.appendLine(`[JourneyProvider] Message received: ${msg?.type}`);
      if (msg?.type === "ready") {
        // Replay auth state on remount so standalone journey panels stay locked
        // after a tab switch resets React state.
        if (BoardEditorProvider.isSignedOut) {
          void webviewPanel.webview.postMessage({ type: "authRequired" });
        }
        pushDocumentToWebview();
        return;
      }
      JOURNEY_MESSAGE_HANDLERS[msg?.type]?.(document, msg);
    });

    webviewPanel.onDidDispose(() => {
      BoardEditorProvider.unregisterWebview(webviewPanel.webview);
      docChange.dispose();
      viewStateChange.dispose();
    });
  }
}
