/**
 * Shared utility for identifying Adaptive Agent nodes.
 *
 * Used across journey board and webview components to detect
 * when special handling is needed for adaptive agent configuration.
 */

export interface AgentNodeData {
  agentMapping?: {
    agentId?: string;
    agentName?: string;
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

/**
 * Checks if a node represents an Adaptive Agent.
 *
 * @param nodeData - Node data containing agentMapping
 * @returns true if the node is an adaptive agent
 */
export function isAdaptiveAgent(nodeData: AgentNodeData | Record<string, unknown>): boolean {
  const mapping = (nodeData as AgentNodeData).agentMapping;
  if (!mapping) return false;

  const id = mapping.agentId ?? '';
  const name = mapping.agentName ?? '';
  return (
    id === 'adaptive-agent-001' || id === 'orchestrator-001' || name === 'Adaptive Agent'
  );
}
