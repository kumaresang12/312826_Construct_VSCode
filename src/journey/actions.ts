/**
 * Journey action handlers — prompt construction and dispatch for
 * editor-initiated journey mutations.
 *
 * This is an **application-layer** module within the journey bounded context.
 * It depends on VSCode APIs (`vscode.commands`, `vscode.workspace`) to bridge
 * view events and the chat command system. Pure domain logic lives in
 * `service.ts` and `schema.ts`; this module orchestrates side effects only.
 *
 * Extracted from views/journey/provider to keep view providers thin.
 * Each handler validates input, builds an LLM prompt, and dispatches
 * to the chat via `construct.chat.sendJourneyAction`.
 *
 * @module journey/actions
 */

import * as vscode from 'vscode';
import { OPEN_EXTENSIONS_FOR_STEP_CMD, SEND_JOURNEY_ACTION_CMD } from '../commands/ids';
import { findNodeInJourney } from './node-lookup';

/** Default node type when addNodeRequest omits nodeType. */
const DEFAULT_NODE_TYPE = 'agent';

/**
 * Suggests a unique node ID based on type and existing node count.
 * @internal
 */
function suggestNodeId(journeyText: string, nodeType: string): string {
  const prefix = nodeType === 'agent' ? 'a' : 's';
  let count = 0;
  try {
    const journey = JSON.parse(journeyText);
    if (Array.isArray(journey.nodes)) {
      count = journey.nodes.filter(
        (n: { id?: string }) => typeof n.id === 'string' && n.id.startsWith(prefix)
      ).length;
    }
  } catch {
    // fall through with count 0
  }
  return `${prefix}${count + 1}`;
}

/**
 * Builds a natural language prompt for an add-node amendment request.
 *
 * The prompt is written as a conversational amendment (matching what a user
 * would type in chat) so that the Integration Hub backend's journey builder
 * skill processes it correctly and emits a full updated EXECUTION_PAYLOAD with
 * agent matching. Tool-call–style prompts are stripped by the IH backend before
 * reaching the LLM, making them ineffective.
 *
 * For local Anthropic model paths the same natural language also guides the
 * LLM to use the restricted journey tools (add_journey_node / add_journey_edge).
 *
 * @internal
 */
function buildAddNodePrompt(opts: {
  nodeType: string;
  nodeId: string;
  label: string;
  description?: string;
  stepType?: string;
  relativePath: string;
  sourceNodeId: string;
  sourceNodeType?: string;
  sourceNodeLabel?: string;
}): string {
  const {
    nodeType,
    nodeId: _nodeId,
    label,
    description,
    stepType,
    relativePath,
    sourceNodeId,
    sourceNodeType,
    sourceNodeLabel,
  } = opts;

  const lines: string[] = [];

  // --- Natural language amendment request ---
  const isAgent = nodeType === 'agent';
  const stepOrAgent = isAgent ? 'agent' : 'step';
  const stepTypeClause = !isAgent && stepType ? ` (step type: ${stepType})` : '';

  lines.push(
    `Add a new ${stepOrAgent}${stepTypeClause} called "${label}" to the journey at "${relativePath}".`
  );

  if (description) {
    lines.push(`Description: ${description}`);
  }

  if (sourceNodeLabel && sourceNodeType) {
    const sourceKind = sourceNodeType === 'journeyStep' ? 'step' : 'node';
    lines.push(
      `Position it after the "${sourceNodeLabel}" ${sourceKind} (node ID: "${sourceNodeId}").`
    );
  } else {
    lines.push(`Connect it from node "${sourceNodeId}".`);
  }

  lines.push('');
  lines.push(
    'Return the complete revised plan and updated EXECUTION_PAYLOAD so the .journey, ' +
      'plan markdown, and .board files are regenerated with this new step included.'
  );

  return lines.join('\n');
}

// ---------------------------------------------------------------------------
// Public action handlers
// ---------------------------------------------------------------------------

/**
 * Handles a request to remove a node.
 *
 * Dispatches to the chat via SEND_JOURNEY_ACTION_CMD so the IH skill
 * regenerates the EXECUTION_PAYLOAD and rewrites all artifacts
 * (.journey, plan markdown, .board) without the removed step.
 *
 * @param document - Journey text document
 * @param msg - Message from the webview
 */
export function handleRemoveNodeRequest(
  document: vscode.TextDocument,
  msg: { nodeId?: unknown }
): void {
  const nodeId = typeof msg.nodeId === 'string' ? msg.nodeId.trim() : '';
  if (!nodeId) {
    return;
  }

  const relativePath = vscode.workspace.asRelativePath(document.uri);
  const journeyText = document.getText();
  const meta = findNodeInJourney(journeyText, nodeId);

  const prompt = [
    `Remove the step "${meta?.label ?? nodeId}" from the journey workflow for "${relativePath}".`,
    `Keep all other steps, phases, sub-phases, and edges unchanged.`,
    ``,
    `Return the complete revised plan and updated EXECUTION_PAYLOAD so the .journey, ` +
      `plan markdown, and .board files are regenerated without this step.`,
  ].join('\n');

  vscode.commands.executeCommand(
    SEND_JOURNEY_ACTION_CMD,
    {
      action: 'remove' as const,
      nodeId,
      nodeType: meta?.type,
      label: meta?.label,
    },
    prompt
  );
}

/**
 * Handles a request to update a node's data.
 *
 * @param document - Journey text document
 * @param msg - Message from the webview
 */
export function handleUpdateNodeRequest(
  document: vscode.TextDocument,
  msg: { nodeId?: unknown; data?: unknown }
): void {
  const nodeId = typeof msg.nodeId === 'string' ? msg.nodeId.trim() : '';
  if (!nodeId) {
    return;
  }

  const updatedData =
    typeof msg.data === 'object' && msg.data !== null ? (msg.data as Record<string, unknown>) : {};
  if (Object.keys(updatedData).length === 0) {
    return;
  }

  const relativePath = vscode.workspace.asRelativePath(document.uri);
  const journeyText = document.getText();
  const meta = findNodeInJourney(journeyText, nodeId);

  const changedFields = Object.entries(updatedData)
    .map(([k, v]) => `${k}: "${v}"`)
    .join(', ');

  const prompt =
    `Update node "${nodeId}" in the journey file at "${relativePath}". ` +
    `Set the following data fields: ${changedFields}.\n\n` +
    `Current journey state:\n\`\`\`json\n${journeyText}\n\`\`\``;
  vscode.commands.executeCommand(
    SEND_JOURNEY_ACTION_CMD,
    {
      action: 'update' as const,
      nodeId,
      nodeType: meta?.type,
      label: meta?.label,
      data: updatedData,
    },
    prompt
  );
}

/**
 * Handles a request to add a new node.
 *
 * @param document - Journey text document
 * @param msg - Message from the webview
 */
export function handleAddNodeRequest(
  document: vscode.TextDocument,
  msg: {
    label?: unknown;
    sourceNodeId?: unknown;
    nodeType?: unknown;
    description?: unknown;
    stepType?: unknown;
  }
): void {
  const label = typeof msg.label === 'string' ? msg.label.trim() : '';
  const sourceNodeId = typeof msg.sourceNodeId === 'string' ? msg.sourceNodeId : '';
  if (!label || !sourceNodeId) {
    return;
  }

  const nodeType = typeof msg.nodeType === 'string' ? msg.nodeType : DEFAULT_NODE_TYPE;
  const description = typeof msg.description === 'string' ? msg.description : undefined;
  const stepType = typeof msg.stepType === 'string' ? msg.stepType : undefined;

  const relativePath = vscode.workspace.asRelativePath(document.uri);
  const journeyText = document.getText();
  const sourceMeta = findNodeInJourney(journeyText, sourceNodeId);
  const sourceNodeType = sourceMeta?.type;
  const sourceNodeLabel = sourceMeta?.label ?? sourceNodeId;

  const nodeId = suggestNodeId(journeyText, nodeType);

  const prompt = buildAddNodePrompt({
    nodeType,
    nodeId,
    label,
    description,
    stepType,
    relativePath,
    sourceNodeId,
    sourceNodeType,
    sourceNodeLabel,
  });

  vscode.commands.executeCommand(
    SEND_JOURNEY_ACTION_CMD,
    {
      action: 'add' as const,
      nodeType,
      label,
      sourceNodeId,
      description,
      sourceNodeType,
      sourceNodeLabel,
    },
    prompt
  );
}

/**
 * Dispatches a map-agent action for the given document and agent details.
 *
 * Shared by the journey editor's `handleMapAgentRequest` and the extensions
 * provider's agent selection flow to avoid duplicating prompt construction.
 *
 * @param document - Journey text document
 * @param nodeId - ID of the node to map the agent to
 * @param agentId - Agent identifier
 * @param agentName - Optional display name of the agent
 * @param provider - Optional provider name
 * @param model - Optional model name
 */
export function dispatchMapAgentAction(
  document: vscode.TextDocument,
  nodeId: string,
  agentId: string,
  agentName?: string,
  provider?: string,
  model?: string
): void {
  const relativePath = vscode.workspace.asRelativePath(document.uri);
  const journeyText = document.getText();
  const meta = findNodeInJourney(journeyText, nodeId);

  const details = [
    `agentId: "${agentId}"`,
    agentName && `agentName: "${agentName}"`,
    provider && `provider: "${provider}"`,
    model && `model: "${model}"`,
  ]
    .filter(Boolean)
    .join(', ');

  const prompt =
    `Map agent to node "${nodeId}" in the journey file at "${relativePath}". ` +
    `Set data.agentMapping to { ${details} }.\n\n` +
    `Current journey state:\n\`\`\`json\n${journeyText}\n\`\`\``;
  vscode.commands.executeCommand(
    SEND_JOURNEY_ACTION_CMD,
    {
      action: 'mapAgent' as const,
      nodeId,
      label: meta?.label,
      agentId,
      agentName,
      provider,
      model,
    },
    prompt
  );
}

/**
 * Handles a request to map an agent to a node.
 *
 * @param document - Journey text document
 * @param msg - Message from the webview
 */
export function handleMapAgentRequest(
  document: vscode.TextDocument,
  msg: {
    nodeId?: unknown;
    agentId?: unknown;
    agentName?: unknown;
    provider?: unknown;
    model?: unknown;
  }
): void {
  const nodeId = typeof msg.nodeId === 'string' ? msg.nodeId.trim() : '';
  const agentId = typeof msg.agentId === 'string' ? msg.agentId.trim() : '';
  if (!nodeId || !agentId) {
    return;
  }

  const agentName = typeof msg.agentName === 'string' ? msg.agentName : undefined;
  const provider = typeof msg.provider === 'string' ? msg.provider : undefined;
  const model = typeof msg.model === 'string' ? msg.model : undefined;
  dispatchMapAgentAction(document, nodeId, agentId, agentName, provider, model);
}

/**
 * Handles a request to remove an agent mapping.
 *
 * @param document - Journey text document
 * @param msg - Message from the webview
 */
export function handleRemoveAgentMappingRequest(
  document: vscode.TextDocument,
  msg: { nodeId?: unknown; workflowId?: unknown; stepNumber?: unknown; planVersion?: unknown }
): void {
  const nodeId = typeof msg.nodeId === 'string' ? msg.nodeId.trim() : '';
  if (!nodeId) {
    return;
  }

  // Prefer caller-supplied context (e.g. from board ConfigurationPanel).
  // Fall back to reading workflowId + stepNumber from the journey document itself.
  let workflowId = typeof msg.workflowId === 'string' ? msg.workflowId.trim() : '';
  let stepNumber = typeof msg.stepNumber === 'string' ? msg.stepNumber.trim() : '';
  const planVersionFromMsg = typeof msg.planVersion === 'number' ? msg.planVersion : undefined;

  if (!workflowId || !stepNumber) {
    try {
      const journeyDoc = JSON.parse(document.getText()) as {
        workflowId?: string;
        planVersion?: number;
        nodes?: Array<{ id: string; data?: { stepNumber?: string } }>;
      };
      if (!workflowId && journeyDoc.workflowId) {
        workflowId = journeyDoc.workflowId;
      }
      if (!stepNumber) {
        const node = journeyDoc.nodes?.find((n) => n.id === nodeId);
        const raw = node?.data?.stepNumber ?? '';
        // Normalise: "6" → "Step: 6", "Step: 6" stays as-is.
        if (raw) {
          stepNumber = /^step\s*:/i.test(raw) ? raw : `Step: ${raw}`;
        }
      }
    } catch {
      // Malformed JSON — fall through to LLM path.
    }
  }

  // When we have both identifiers, send the strict control action.
  if (workflowId && stepNumber) {
    const actionPayload: Record<string, unknown> = {
      action: 'clear_step_agent',
      workflow_id: workflowId,
      step_number: stepNumber,
    };
    const planVersion = planVersionFromMsg;
    if (planVersion !== undefined) {
      actionPayload['plan_version'] = planVersion;
    }
    const meta = findNodeInJourney(document.getText(), nodeId);
    vscode.commands.executeCommand(
      SEND_JOURNEY_ACTION_CMD,
      {
        action: 'clearStepAgent' as const,
        nodeId,
        label: meta?.label,
      },
      JSON.stringify(actionPayload)
    );
    return;
  }

  // Fallback: no workflow context — use LLM tool path.
  const relativePath = vscode.workspace.asRelativePath(document.uri);
  const journeyText = document.getText();
  const meta = findNodeInJourney(journeyText, nodeId);

  const prompt =
    `Remove the agent mapping from node "${nodeId}" in the journey file at "${relativePath}". ` +
    `Set data.agentMapping to null or remove the field.\n\n` +
    `Current journey state:\n\`\`\`json\n${journeyText}\n\`\`\``;
  vscode.commands.executeCommand(
    SEND_JOURNEY_ACTION_CMD,
    {
      action: 'removeAgentMapping' as const,
      nodeId,
      label: meta?.label,
    },
    prompt
  );
}

/**
 * Dispatches a map-tool action for the given document and tool details.
 *
 * @param document - Journey text document
 * @param nodeId - ID of the node to map the tool to
 * @param toolId - Tool identifier
 * @param toolName - Optional display name of the tool
 * @param serverName - Optional MCP server name
 */
export function dispatchMapToolAction(
  document: vscode.TextDocument,
  nodeId: string,
  toolId: string,
  toolName?: string,
  serverName?: string
): void {
  const relativePath = vscode.workspace.asRelativePath(document.uri);
  const journeyText = document.getText();
  const meta = findNodeInJourney(journeyText, nodeId);

  const details = [
    `toolId: "${toolId}"`,
    toolName && `toolName: "${toolName}"`,
    serverName && `serverName: "${serverName}"`,
  ]
    .filter(Boolean)
    .join(', ');

  const prompt =
    `Map tool to node "${nodeId}" in the journey file at "${relativePath}". ` +
    `Set data.toolMapping to { ${details} }.\n\n` +
    `Current journey state:\n\`\`\`json\n${journeyText}\n\`\`\``;
  vscode.commands.executeCommand(
    SEND_JOURNEY_ACTION_CMD,
    {
      action: 'mapTool' as const,
      nodeId,
      label: meta?.label,
      toolId,
      toolName,
      serverName,
    },
    prompt
  );
}

/**
 * Handles a request to map a tool to a node.
 *
 * @param document - Journey text document
 * @param msg - Message from the webview
 */
export function handleMapToolRequest(
  document: vscode.TextDocument,
  msg: { nodeId?: unknown; toolId?: unknown; toolName?: unknown; serverName?: unknown }
): void {
  const nodeId = typeof msg.nodeId === 'string' ? msg.nodeId.trim() : '';
  const toolId = typeof msg.toolId === 'string' ? msg.toolId.trim() : '';
  if (!nodeId || !toolId) {
    return;
  }

  const toolName = typeof msg.toolName === 'string' ? msg.toolName : undefined;
  const serverName = typeof msg.serverName === 'string' ? msg.serverName : undefined;
  dispatchMapToolAction(document, nodeId, toolId, toolName, serverName);
}

/**
 * Handles a request to remove a tool mapping.
 *
 * @param document - Journey text document
 * @param msg - Message from the webview
 */
export function handleRemoveToolMappingRequest(
  document: vscode.TextDocument,
  msg: { nodeId?: unknown }
): void {
  const nodeId = typeof msg.nodeId === 'string' ? msg.nodeId.trim() : '';
  if (!nodeId) {
    return;
  }

  const relativePath = vscode.workspace.asRelativePath(document.uri);
  const journeyText = document.getText();
  const meta = findNodeInJourney(journeyText, nodeId);

  const prompt =
    `Remove the tool mapping from node "${nodeId}" in the journey file at "${relativePath}". ` +
    `Set data.toolMapping to null or remove the field.\n\n` +
    `Current journey state:\n\`\`\`json\n${journeyText}\n\`\`\``;
  vscode.commands.executeCommand(
    SEND_JOURNEY_ACTION_CMD,
    {
      action: 'removeToolMapping' as const,
      nodeId,
      label: meta?.label,
    },
    prompt
  );
}

/**
 * Handles a request to add a user to a node.
 *
 * @param document - Journey text document
 * @param msg - Message from the webview
 */
export function handleAddUserRequest(
  document: vscode.TextDocument,
  msg: { nodeId?: unknown; userName?: unknown; role?: unknown }
): void {
  const nodeId = typeof msg.nodeId === 'string' ? msg.nodeId.trim() : '';
  const userName = typeof msg.userName === 'string' ? msg.userName.trim() : '';
  if (!nodeId || !userName) {
    return;
  }

  const role = typeof msg.role === 'string' ? msg.role : undefined;
  const relativePath = vscode.workspace.asRelativePath(document.uri);
  const journeyText = document.getText();
  const meta = findNodeInJourney(journeyText, nodeId);

  const roleStr = role ? ` with role "${role}"` : '';
  const prompt =
    `Add user "${userName}"${roleStr} to the assignedUsers array of node "${nodeId}" in the journey file at "${relativePath}".\n\n` +
    `Current journey state:\n\`\`\`json\n${journeyText}\n\`\`\``;
  vscode.commands.executeCommand(
    SEND_JOURNEY_ACTION_CMD,
    {
      action: 'addUser' as const,
      nodeId,
      label: meta?.label,
      userName,
      role,
    },
    prompt
  );
}

/**
 * Handles a request to remove a user from a node.
 *
 * @param document - Journey text document
 * @param msg - Message from the webview
 */
export function handleRemoveUserRequest(
  document: vscode.TextDocument,
  msg: { nodeId?: unknown; userName?: unknown }
): void {
  const nodeId = typeof msg.nodeId === 'string' ? msg.nodeId.trim() : '';
  const userName = typeof msg.userName === 'string' ? msg.userName.trim() : '';
  if (!nodeId || !userName) {
    return;
  }

  const relativePath = vscode.workspace.asRelativePath(document.uri);
  const journeyText = document.getText();
  const meta = findNodeInJourney(journeyText, nodeId);

  const prompt =
    `Remove user "${userName}" from the assignedUsers array of node "${nodeId}" in the journey file at "${relativePath}".\n\n` +
    `Current journey state:\n\`\`\`json\n${journeyText}\n\`\`\``;
  vscode.commands.executeCommand(
    SEND_JOURNEY_ACTION_CMD,
    {
      action: 'removeUser' as const,
      nodeId,
      label: meta?.label,
      userName,
    },
    prompt
  );
}

/**
 * Handles a request to open the extensions explorer for a node.
 *
 * @param document - Journey text document
 * @param msg - Message from the webview
 */
export function handleExploreExtensionsRequest(
  document: vscode.TextDocument,
  msg: { nodeId?: unknown }
): void {
  const exploreNodeId = typeof msg.nodeId === 'string' ? msg.nodeId.trim() : '';
  const journeyText = document.getText();
  const exploreMeta = exploreNodeId ? findNodeInJourney(journeyText, exploreNodeId) : undefined;
  const exploreLabel = exploreMeta?.label ?? exploreNodeId;
  void vscode.commands.executeCommand(
    OPEN_EXTENSIONS_FOR_STEP_CMD,
    exploreNodeId,
    exploreLabel,
    document.uri
  );
}
