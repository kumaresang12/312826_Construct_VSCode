/**
 * Admin panel provider — editor-area panel for adaptive agent configuration.
 *
 * Opens when user clicks an Adaptive Agent node in the journey board.
 * Presents a wizard UI for configuring custom agent parameters.
 * Submits simple user input to backend (backend handles A2A AgentCard transformation).
 *
 * @module views/admin/provider
 */

import * as vscode from 'vscode';
import type { AdaptiveAgentLifecycleEvent } from '../../brain/types';
import { SEND_JOURNEY_ACTION_CMD } from '../../commands/ids';
import { resolveStepContextFromJourney, resolveStepNumberFromJourney } from '../../journey/node-lookup';
import type { JourneyActionMeta } from '../../journey/types';
import { getWebviewHtml } from '../webview-html';

/** View type identifier for the Admin panel (used in serializer registration). */
export const ADMIN_VIEW_TYPE = 'construct.admin';

/** Display title shown in the panel tab. */
const ADMIN_PANEL_TITLE = 'Adaptive Agent Configuration';

/** Singleton panel instance — only one admin panel open at a time. */
let currentPanel: vscode.WebviewPanel | undefined = undefined;

/** Pending message handler callback — set when panel is waiting for config submission. */
let pendingSubmitHandler:
  | ((config: Record<string, unknown>) => void | Promise<void>)
  | undefined = undefined;

/**
 * Predicts the agent_id Integration Hub assigns to a freshly configured agent.
 *
 * Must match IH's slug rule exactly — the FE has no synchronous access to the
 * id IH generates, yet uses this value for the build/deploy/remap requests.
 * IH strips apostrophes ("Raksha's" → "rakshas") rather than turning them into a
 * separator, then collapses other non-alphanumeric runs to underscores. Getting
 * this wrong produces a "No stored artifact for agent_id …" mismatch on the BE.
 */
function agentIdFromConfigName(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/['’`]/g, '') // strip apostrophes/quotes (IH removes, doesn't separate)
    .replace(/[^a-z0-9]+/g, '_') // other non-alphanumeric runs → underscore
    .replace(/^_+|_+$/g, ''); // trim leading/trailing underscores
  return 'agent_' + slug;
}

/**
 * Context for the step the open admin panel was launched from, plus the agent
 * the user is configuring. Captured when the panel opens (step) and on config
 * submit (agent), then used at deploy-completion to remap the freshly deployed
 * adaptive agent onto its originating step.
 */
interface AdaptiveAgentMappingContext {
  nodeId: string;
  workflowId?: string;
  stepNumber?: string;
  planVersion?: number;
  stepLabel?: string;
  agentId?: string;
  agentName?: string;
}

interface AdminPanelStepContext {
  stepNumber?: string;
  stepName?: string;
  stepDescription?: string;
}

/** Step + agent context for the currently open panel (cleared on dispose). */
let currentPanelContext: AdaptiveAgentMappingContext | undefined = undefined;

/** Extracts the step/workflow context from the node data the panel was opened with. */
function readMappingContext(
  nodeId: string,
  nodeData: Record<string, unknown>
): AdaptiveAgentMappingContext {
  const stepNumberRaw = nodeData.stepNumber;
  return {
    nodeId,
    workflowId: typeof nodeData.workflowId === 'string' ? nodeData.workflowId : undefined,
    stepNumber:
      typeof stepNumberRaw === 'string'
        ? stepNumberRaw
        : typeof stepNumberRaw === 'number'
          ? String(stepNumberRaw)
          : undefined,
    planVersion: typeof nodeData.planVersion === 'number' ? nodeData.planVersion : undefined,
    stepLabel: typeof nodeData.stepName === 'string' ? nodeData.stepName : undefined,
  };
}

/**
 * Remaps a freshly created/deployed adaptive agent onto the step the user
 * launched the panel from.
 *
 * Sent as a structured JSON control action using IH's `mapAgent` action (not
 * `use_alternate_agent`): `use_alternate_agent` requires the agent to already be
 * in the step's `secondaryAgents`, which a brand-new adaptive agent is not.
 * `mapAgent` instead supplies the agent directly via `agentMapping`, so IH
 * resolves it and updates the execution payload — regenerating the
 * .journey/.board/plan with the new agent on the step.
 *
 * No-op (with a log) if the step/workflow or agent identity is unknown.
 */
/**
 * Returns the raw text of the workflow's `.journey` document.
 *
 * Checks open editors first (fast), then falls back to scanning the workspace on
 * disk. The `.journey` is generated alongside the `.board`, so it exists on disk
 * even when the panel was opened from the board view (where the journey file
 * isn't open). Returns undefined if no matching journey is found.
 */
async function findJourneyTextForWorkflow(workflowId: string): Promise<string | undefined> {
  const matchesWorkflow = (text: string): boolean => {
    try {
      return (JSON.parse(text) as { workflowId?: string }).workflowId === workflowId;
    } catch {
      return false;
    }
  };

  // 1. Open editors — no disk I/O.
  for (const doc of vscode.workspace.textDocuments) {
    if (doc.fileName.endsWith('.journey') && matchesWorkflow(doc.getText())) {
      return doc.getText();
    }
  }

  // 2. Workspace files on disk (covers board-view deploys, where the journey
  //    file is generated but not open).
  const files = await vscode.workspace.findFiles('**/*.journey', '**/node_modules/**');
  for (const uri of files) {
    try {
      const text = Buffer.from(await vscode.workspace.fs.readFile(uri)).toString('utf8');
      if (matchesWorkflow(text)) {
        return text;
      }
    } catch {
      // Skip unreadable/malformed files.
    }
  }
  return undefined;
}

function readPanelStepContextFromNodeData(nodeData: Record<string, unknown>): AdminPanelStepContext {
  const stepNumberRaw = nodeData.stepNumber;
  const stepNameRaw = nodeData.stepName ?? nodeData.label;
  const stepDescriptionRaw = nodeData.stepDescription ?? nodeData.description;

  return {
    stepNumber:
      typeof stepNumberRaw === 'string'
        ? stepNumberRaw
        : typeof stepNumberRaw === 'number'
          ? String(stepNumberRaw)
          : undefined,
    stepName: typeof stepNameRaw === 'string' ? stepNameRaw : undefined,
    stepDescription: typeof stepDescriptionRaw === 'string' ? stepDescriptionRaw : undefined,
  };
}

async function resolvePanelStepContext(
  nodeId: string,
  nodeData: Record<string, unknown>
): Promise<AdminPanelStepContext> {
  const fromNodeData = readPanelStepContextFromNodeData(nodeData);
  if (fromNodeData.stepName && fromNodeData.stepDescription && fromNodeData.stepNumber) {
    return fromNodeData;
  }

  const workflowId = typeof nodeData.workflowId === 'string' ? nodeData.workflowId : undefined;
  if (!workflowId) {
    return fromNodeData;
  }

  const journeyText = await findJourneyTextForWorkflow(workflowId);
  if (!journeyText) {
    return fromNodeData;
  }

  const resolved = resolveStepContextFromJourney(journeyText, nodeId);
  if (!resolved) {
    return fromNodeData;
  }

  return {
    stepNumber: fromNodeData.stepNumber ?? resolved.stepNumber,
    stepName: fromNodeData.stepName ?? resolved.stepName,
    stepDescription: fromNodeData.stepDescription ?? resolved.stepDescription,
  };
}

async function remapDeployedAgentToStep(ctx: AdaptiveAgentMappingContext): Promise<void> {
  // The panel may open from a node that doesn't carry a stepNumber (e.g. a
  // journey agent node — only its linked step node has one), or from the board
  // view (journey file not open). Recover it from the workflow's journey doc by
  // following the agent→step edge before bailing.
  let stepNumber = ctx.stepNumber;
  if (!stepNumber && ctx.workflowId) {
    const journeyText = await findJourneyTextForWorkflow(ctx.workflowId);
    if (journeyText) {
      stepNumber = resolveStepNumberFromJourney(journeyText, ctx.nodeId);
      if (stepNumber) {
        console.log(
          `[AdminPanel] Recovered stepNumber '${stepNumber}' for node ${ctx.nodeId} from journey doc`
        );
      }
    }
  }

  if (!ctx.workflowId || !stepNumber || !ctx.agentId) {
    console.warn(
      '[AdminPanel] Skipping agent remap — missing step/workflow or agent context:',
      { ...ctx, resolvedStepNumber: stepNumber }
    );
    return;
  }

  // Field shape must match IH's _try_parse_map_agent_action (allowed fields:
  // action, workflow_id, step_number, node_id, agentMapping, plan_version) — any
  // extra top-level field causes IH to reject the payload.
  const actionPayload: Record<string, unknown> = {
    action: 'mapAgent',
    workflow_id: ctx.workflowId,
    step_number: stepNumber,
    node_id: ctx.nodeId,
    agentMapping: {
      agentId: ctx.agentId,
      agentName: ctx.agentName || ctx.agentId,
    },
  };
  if (ctx.planVersion !== undefined) {
    actionPayload['plan_version'] = ctx.planVersion;
  }

  const meta: JourneyActionMeta = {
    action: 'mapAgent',
    nodeId: ctx.nodeId,
    // Prefer the step number ("Step: N") so the chat card reads "for Step: N".
    label: stepNumber ?? ctx.stepLabel,
    agentId: ctx.agentId,
    agentName: ctx.agentName,
  };

  console.log('[AdminPanel] Remapping deployed agent to step (structured mapAgent):', actionPayload);
  void vscode.commands.executeCommand(
    SEND_JOURNEY_ACTION_CMD,
    meta,
    JSON.stringify(actionPayload)
  );
}

/**
 * Routes an Integration Hub `adaptive_agent_lifecycle` event to the open admin
 * panel so build/deploy completion drives the wizard UI.
 *
 * Build and deploy are performed by IH (not by this extension); IH signals
 * completion over SSE, which the chat transport forwards here via the host
 * composition. Build → unlocks the Deploy step; deploy → closes the panel on
 * success. Other operations (e.g. create) are ignored.
 *
 * @param ev - Parsed lifecycle event (eventStatus, status, result, eventMessage).
 */
export function postAdaptiveAgentLifecycle(ev: AdaptiveAgentLifecycleEvent): void {
  if (!currentPanel) {
    return;
  }
  const op = ev.eventStatus.toLowerCase();
  const failed = ev.status === 'error' || op.includes('fail');

  if (op.includes('create') && !failed) {
    // Parse agent_port from the agent_url returned by ASL (e.g. "http://host:8000")
    // and forward it to the admin webview so it can be included in the deploy payload.
    // Also extract agent_id (UUID) from the CREATE response so BUILD can use it.
    const agentUrl = typeof ev.result.agent_url === 'string' ? ev.result.agent_url : '';
    const agentId = typeof ev.result.agent_id === 'string' ? ev.result.agent_id : '';
    let agentPort: number | undefined;
    try {
      const parsed = new URL(agentUrl);
      const p = parseInt(parsed.port, 10);
      if (!isNaN(p) && p > 0) { agentPort = p; }
    } catch {
      // malformed URL — omit port
    }
    if (agentPort !== undefined) {
      currentPanel.webview.postMessage({ type: 'agentPort', agent_port: agentPort });
    }
    // Send the real agent_id from ASL's CREATE response (UUID format)
    if (agentId) {
      currentPanel.webview.postMessage({ type: 'agentCreated', agent_id: agentId });
    }
    return;
  }

  if (op.includes('build')) {
    if (failed) {
      currentPanel.webview.postMessage({
        type: 'buildFailed',
        errors: [ev.eventMessage || 'Build failed'],
      });
      return;
    }
    const imageName = typeof ev.result.image_name === 'string' ? ev.result.image_name : undefined;
    currentPanel.webview.postMessage({
      type: 'buildComplete',
      image_name: imageName,
    });
    return;
  }

  if (op.includes('deploy')) {
    if (failed) {
      currentPanel.webview.postMessage({
        type: 'deployFailed',
        errors: [ev.eventMessage || 'Deploy failed'],
      });
      return;
    }
    // Deployment (and LiteLLM registration) succeeded. Remap the just-deployed
    // agent onto the step the panel was launched from, then close the panel.
    // Capture the context first — dispose() clears it via onDidDispose.
    const ctx = currentPanelContext;
    console.log('[AdminPanel] Deploy succeeded — remapping agent to step and closing panel');
    currentPanel.dispose();
    if (ctx) {
      void remapDeployedAgentToStep(ctx);
    }
    return;
  }

  if (op.includes('refine')) {
    if (failed) {
      currentPanel.webview.postMessage({
        type: 'instructionRefineFailed',
        errors: [ev.eventMessage || 'Refinement failed'],
      });
      return;
    }
    const refinedInstructions = typeof ev.result.refined_instructions === 'string'
      ? ev.result.refined_instructions
      : undefined;
    currentPanel.webview.postMessage({
      type: 'instructionRefined',
      refined_instructions: refinedInstructions,
    });
  }
}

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
  
  // Remember the step/workflow this panel was launched from so the deployed
  // agent can be remapped onto it once the create→build→deploy flow completes.
  currentPanelContext = readMappingContext(nodeId, nodeData);

  // Reveal existing panel if already open
  if (currentPanel) {
    console.log('[AdminPanel] Revealing existing panel');
    currentPanel.reveal(vscode.ViewColumn.One);
    pendingSubmitHandler = onSubmit;
    void resolvePanelStepContext(nodeId, nodeData).then((stepContext) => {
      currentPanel?.webview.postMessage({
        type: 'panelContext',
        stepContext,
      });
    });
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
    currentPanelContext = undefined;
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
  panel.webview.html = await getWebviewHtml(panel.webview, extensionUri, 'admin', vscode.l10n.bundle);
  console.log('[AdminPanel] Webview HTML set');

  const handlers: Record<
    string,
    ((msg: Record<string, unknown>) => void | Promise<void>) | undefined
  > = {
    ready: async () => {
      console.log('[AdminPanel] Webview ready');
      const stepContext = await resolvePanelStepContext(nodeId, nodeData);
      panel.webview.postMessage({
        type: 'panelContext',
        stepContext,
      });
    },
    submitAdaptiveAgentConfig: async (msg) => {
      const simpleConfig = msg.config as Record<string, unknown>;
      console.log('[AdminPanel] Received simple config:', simpleConfig);
      
      try {
        // Basic validation of required fields
        const errors: string[] = [];
        if (!simpleConfig.name || typeof simpleConfig.name !== 'string' || !simpleConfig.name.trim()) {
          errors.push('Agent name is required');
        }
        if (!simpleConfig.description || typeof simpleConfig.description !== 'string' || !simpleConfig.description.trim()) {
          errors.push('Agent description is required');
        }
        if (!Array.isArray(simpleConfig.skills) || simpleConfig.skills.length === 0) {
          errors.push('At least one skill is required');
        }
        
        if (errors.length > 0) {
          console.error('[AdminPanel] Validation failed:', errors);
          panel.webview.postMessage({
            type: 'error',
            errors,
          });
          return;
        }
        
        // Submit the simple config directly to backend (backend will handle A2A transformation)
        if (pendingSubmitHandler) {
          await pendingSubmitHandler(simpleConfig);
          const agentName = simpleConfig.name as string;
          const agentId = agentIdFromConfigName(agentName);
          // Remember which agent this panel is creating so it can be remapped
          // onto its originating step once deployed.
          if (currentPanelContext) {
            currentPanelContext.agentId = agentId;
            currentPanelContext.agentName = agentName;
          }
          // Note: agentCreated message with real agent_id (UUID) will be sent
          // by postAdaptiveAgentLifecycle when the CREATE lifecycle event arrives.
        }
      } catch (error) {
        console.error('[AdminPanel] Error processing config:', error);
        panel.webview.postMessage({
          type: 'error',
          errors: [error instanceof Error ? error.message : 'Unknown error occurred'],
        });
      }
    },
    buildAdaptiveAgent: async (msg) => {
      const agent_id = msg.agent_id as string;
      console.log('[AdminPanel] Build agent requested:', agent_id);

      // Integration Hub owns the build. We only dispatch the request to chat;
      // IH performs the Docker build and reports completion via the
      // `adaptive_agent_lifecycle` SSE event, which is routed back to this panel
      // (see postAdaptiveAgentLifecycle) to post `buildComplete`/`buildFailed`
      // and unlock the Deploy step. No direct ASL /build call here — that would
      // build the image a second time.
      try {
        await vscode.commands.executeCommand(
          'construct.buildAdaptiveAgent',
          { agent_id }
        );
      } catch (error) {
        console.error('[AdminPanel] Error dispatching build to chat:', error);
        panel.webview.postMessage({
          type: 'buildFailed',
          errors: [error instanceof Error ? error.message : 'Failed to start build'],
        });
      }
    },
    deployAdaptiveAgent: async (msg) => {
      const agent_id = msg.agent_id as string;
      const image_name = typeof msg.image_name === 'string' ? msg.image_name : undefined;
      const agent_port = typeof msg.agent_port === 'number' ? msg.agent_port : undefined;
      console.log('[AdminPanel] Deploy agent requested:', agent_id, image_name, agent_port);

      // Integration Hub owns the deploy. We only dispatch the request to chat;
      // IH performs the deploy and reports completion via the
      // `adaptive_agent_lifecycle` SSE event, which is routed back to this panel
      // (see postAdaptiveAgentLifecycle) to close it on success or post
      // `deployFailed`. No direct ASL /deploy call here.
      try {
        await vscode.commands.executeCommand(
          'construct.deployAdaptiveAgent',
          { agent_id, image_name, agent_port }
        );
      } catch (error) {
        console.error('[AdminPanel] Error dispatching deploy to chat:', error);
        panel.webview.postMessage({
          type: 'deployFailed',
          errors: [error instanceof Error ? error.message : 'Failed to start deploy'],
        });
      }
    },
    testAdaptiveAgent: async (msg) => {
      const { agent_id } = msg;
      console.log('[AdminPanel] Test agent requested:', agent_id);

      try {
        // Send test command via journey action
        await vscode.commands.executeCommand(
          'construct.testAdaptiveAgent',
          { agent_id }
        );
      } catch (error) {
        console.error('[AdminPanel] Error testing agent:', error);
        panel.webview.postMessage({
          type: 'error',
          errors: [error instanceof Error ? error.message : 'Failed to test agent'],
        });
      }
    },
    refineAdaptiveAgentInstruction: async (msg) => {
      console.log('[AdminPanel] Refine instruction requested');
      try {
        await vscode.commands.executeCommand(
          'construct.refineAdaptiveAgentInstruction',
          {
            step_name: typeof msg.step_name === 'string' ? msg.step_name : undefined,
            step_description: typeof msg.step_description === 'string' ? msg.step_description : undefined,
            step_number: typeof msg.step_number === 'string' ? msg.step_number : undefined,
            current_instructions: typeof msg.current_instructions === 'string' ? msg.current_instructions : '',
            agent_name: typeof msg.agent_name === 'string' ? msg.agent_name : '',
            agent_description: typeof msg.agent_description === 'string' ? msg.agent_description : '',
          }
        );
      } catch (error) {
        console.error('[AdminPanel] Error dispatching refine instruction:', error);
        panel.webview.postMessage({
          type: 'instructionRefineFailed',
          errors: [error instanceof Error ? error.message : 'Failed to start refinement'],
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
      'admin',
      vscode.l10n.bundle,
    );

    webviewPanel.webview.onDidReceiveMessage(async (message) => {
      if (message.type === 'submitAdaptiveAgentConfig' && pendingSubmitHandler) {
        const simpleConfig = message.config as Record<string, unknown>;
        await pendingSubmitHandler(simpleConfig);
        // Note: agentCreated message with real agent_id (UUID) will be sent
        // by postAdaptiveAgentLifecycle when the CREATE lifecycle event arrives.
      }
    });

    webviewPanel.onDidDispose(() => {
      currentPanel = undefined;
      pendingSubmitHandler = undefined;
    });
  }
}
