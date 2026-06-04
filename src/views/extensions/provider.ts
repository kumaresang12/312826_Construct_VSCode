/**
 * Extensions catalog webview provider — sidebar view showing agents and tools.
 *
 * Implements `WebviewViewProvider` so the marketplace lives in the primary
 * sidebar alongside Chat and Files.
 *
 * @module views/extensions/provider
 */

import * as vscode from "vscode";
import { dispatchMapAgentAction, dispatchMapToolAction } from "../../journey/actions";
import { fetchMarketplaceAssets } from "../../services/marketplace";
import { getWebviewHtml } from "../webview-html";

/** View type identifier for the Extensions sidebar view. */
export const EXTENSIONS_VIEW_TYPE = "construct.extensions";

/**
 * Context linking the Extensions panel to a journey node awaiting mapping.
 *
 * Set when the journey editor triggers "Explore Extensions" for a specific node,
 * and cleared after the user selects an agent/tool or cancels.
 */
interface StepContext {
  /** ID of the journey node awaiting an agent or tool mapping. */
  nodeId: string;
  /** Display label shown in the Extensions panel banner. */
  label: string;
  /** URI of the `.journey` file containing the target node. */
  journeyUri: vscode.Uri;
}

/**
 * Provides the Extensions webview in the Construct sidebar.
 *
 * Supports step-context mode: when a journey node triggers "Explore Extensions",
 * the provider receives context and forwards it to the webview so both agent
 * and tool cards can offer a "Select" action that maps the selection back to
 * the node via the LLM.
 *
 * Fetches real agent and tool data from the Asset Marketplace (via the
 * Integration Hub's `GET /marketplace/assets` endpoint) and pushes it to the
 * webview for rendering.
 */
export class ExtensionsViewProvider implements vscode.WebviewViewProvider {
  private webviewView: vscode.WebviewView | undefined;
  private stepContext: StepContext | undefined;
  private backendUrl: string | undefined;

  constructor(private readonly extensionUri: vscode.Uri) {}

  /** Set the Integration Hub backend URL so the provider can fetch assets. */
  setBackendUrl(url: string): void {
    this.backendUrl = url;
    void this.fetchAndPostAssets();
  }

  resolveWebviewView(
    webviewView: vscode.WebviewView,
    _context: vscode.WebviewViewResolveContext,
    _token: vscode.CancellationToken,
  ): void {
    this.webviewView = webviewView;

    webviewView.webview.options = {
      enableScripts: true,
      localResourceRoots: [this.extensionUri],
    };

    webviewView.webview.onDidReceiveMessage((msg) => {
      const handlers: Record<string, (() => void) | undefined> = {
        ready: () => { this.postStepContext(); void this.fetchAndPostAssets(); },
        refresh: () => { void this.fetchAndPostAssets(); },
        selectAgentForStep: () => this.handleAgentSelection(msg),
        selectToolForStep: () => this.handleToolSelection(msg),
        cancelStepContext: () => this.clearStepContext(),
      };
      handlers[msg?.type]?.();
    });

    webviewView.onDidDispose(() => {
      this.webviewView = undefined;
    });

    void setupExtensionsWebview(webviewView.webview, this.extensionUri);
  }

  /**
   * Sets step context so the Extensions panel can offer a "Select" action
   * that maps an agent or tool to the given journey node.
   *
   * @param nodeId - ID of the journey node
   * @param label - Display label for the node
   * @param journeyUri - URI of the .journey file
   */
  setStepContext(nodeId: string, label: string, journeyUri: vscode.Uri): void {
    this.stepContext = { nodeId, label, journeyUri };
    this.postStepContext();
  }

  /** Clears the step context and tells the webview to return to normal mode. */
  clearStepContext(): void {
    this.stepContext = undefined;
    this.webviewView?.webview.postMessage({ type: "clearStepContext" });
  }

  private postStepContext(): void {
    if (!this.stepContext || !this.webviewView) {
      return;
    }
    this.webviewView.webview.postMessage({
      type: "setStepContext",
      nodeId: this.stepContext.nodeId,
      label: this.stepContext.label,
    });
  }

  /** Validates the agent selection message and triggers the mapping flow. */
  private handleAgentSelection(msg: {
    agentId?: unknown;
    agentName?: unknown;
  }): void {
    const ctx = this.stepContext;
    if (!ctx) {
      return;
    }

    const agentId =
      typeof msg.agentId === "string" ? msg.agentId.trim() : "";
    if (!agentId) {
      return;
    }

    const agentName =
      typeof msg.agentName === "string" ? msg.agentName : undefined;

    void this.mapAgentViaLlm(ctx, agentId, agentName);
    this.clearStepContext();
  }

  /** Validates the tool selection message and triggers the mapping flow. */
  private handleToolSelection(msg: {
    toolId?: unknown;
    toolName?: unknown;
  }): void {
    const ctx = this.stepContext;
    if (!ctx) {
      return;
    }

    const toolId =
      typeof msg.toolId === "string" ? msg.toolId.trim() : "";
    if (!toolId) {
      return;
    }

    const toolName =
      typeof msg.toolName === "string" ? msg.toolName : undefined;

    void this.mapToolViaLlm(ctx, toolId, toolName);
    this.clearStepContext();
  }

  /**
   * Fetches agents and tools from the Hub and posts them to the webview.
   * Sends a loading indicator first, then the real data (or an error).
   */
  private async fetchAndPostAssets(): Promise<void> {
    if (!this.backendUrl || !this.webviewView) {
      return;
    }

    this.webviewView.webview.postMessage({ type: "assetsLoading" });

    try {
      const data = await fetchMarketplaceAssets(this.backendUrl);
      this.webviewView?.webview.postMessage({
        type: "setAssets",
        agents: data.agents,
        tools: data.tools,
      });
    } catch {
      this.webviewView?.webview.postMessage({
        type: "assetsError",
        message: vscode.l10n.t('Could not load marketplace assets.'),
      });
    }
  }

  /**
   * Reads the journey file and triggers the LLM-mediated agent mapping flow
   * via the shared `dispatchMapAgentAction` helper.
   */
  private async mapAgentViaLlm(
    ctx: StepContext,
    agentId: string,
    agentName: string | undefined,
  ): Promise<void> {
    const document = await vscode.workspace.openTextDocument(ctx.journeyUri);
    dispatchMapAgentAction(document, ctx.nodeId, agentId, agentName);
  }

  /**
   * Reads the journey file and triggers the LLM-mediated tool mapping flow
   * via the shared `dispatchMapToolAction` helper.
   */
  private async mapToolViaLlm(
    ctx: StepContext,
    toolId: string,
    toolName: string | undefined,
  ): Promise<void> {
    const document = await vscode.workspace.openTextDocument(ctx.journeyUri);
    dispatchMapToolAction(document, ctx.nodeId, toolId, toolName);
  }
}

async function setupExtensionsWebview(
  webview: vscode.Webview,
  extensionUri: vscode.Uri,
): Promise<void> {
  webview.html = await getWebviewHtml(webview, extensionUri, "extensions", vscode.l10n.bundle);
}
