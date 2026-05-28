/**
 * Journey view type definitions.
 * Mirrors journey schema shapes for UI components (webview cannot import from src).
 *
 * @module webview/journey/types
 */

/** Configuration panel tab identifiers. */
export type ConfigTab = 'overview' | 'agent' | 'tools' | 'users' | 'history';

/** Agent sub-tab within the agent tab. */
export type AgentSubTab = 'profile' | 'model';

/** Props for the configuration panel overlay. */
export interface ConfigurationPanelProps {
  nodeId: string;
  nodeType: string;
  nodeData: Record<string, unknown>;
  onClose: () => void;
}

/** Agent mapping configuration (mirrors journey schema). */
export interface AgentMapping {
  agentId: string;
  agentName?: string;
  category?: string;
  provider?: string;
  model?: string;
  cost?: string;
  rating?: number;
  about?: string;
}

/** A secondary matched agent candidate (from execution_payload.matches.secondaryAgents). */
export interface AlternateAgent {
  agentId: string;
  agentName?: string;
  provider?: string;
  skills?: string[];
  score?: number;
  justification?: string;
}

/** Tool mapping configuration (mirrors journey schema). */
export interface ToolMapping {
  toolId: string;
  toolName?: string;
  serverName?: string;
  description?: string;
}

/** User assigned to a step (mirrors journey schema). */
export interface AssignedUser {
  name: string;
  email?: string;
  role?: string;
}

/** History log entry for a step. */
export interface HistoryEntry {
  timestamp: string;
  event: string;
}

/** Agent node data shape (label, icon, status, etc.). */
export interface AgentNodeData {
  label?: string;
  description?: string;
  icon?: string;
  iconColor?: string;
  agentType?: string;
  agentMapping?: { agentId?: string; agentName?: string; namespace?: string; [key: string]: unknown };
  status?: string;
  [key: string]: unknown;
}

/** Tool node data shape (toolName, description, score, etc.). */
export interface ToolNodeData {
  label?: string;
  description?: string;
  icon?: string;
  toolName?: string;
  score?: number;
  status?: string;
  [key: string]: unknown;
}
