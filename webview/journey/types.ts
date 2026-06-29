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

/** History log entry for a step (legacy static format). */
export interface HistoryEntry {
  timestamp: string;
  event: string;
}

/** Actor in an audit event. */
export interface AuditActor {
  user_id: string;
  username: string | null;
}

/** Single audit event item returned from GET /v1/audit/events. */
export interface AuditEventItem {
  event_id: string;
  summary: string;
  timestamp: string;
  activity_type: string;
  section: string;
  actor: AuditActor;
  event_data: Record<string, unknown>;
}

/** Available filter options returned alongside audit events. */
export interface AvailableFilters {
  sections: string[];
  users: AuditActor[];
  activity_types: string[];
}

/** Full paginated response from GET /v1/audit/events. */
export interface StepHistoryResponse {
  total: number;
  limit: number;
  offset: number;
  sort: string;
  events: AuditEventItem[];
  available_filters: AvailableFilters;
}

/** Agent node data shape (label, icon, status, etc.). */
export interface AgentNodeData {
  label?: string;
  description?: string;
  icon?: string;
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
