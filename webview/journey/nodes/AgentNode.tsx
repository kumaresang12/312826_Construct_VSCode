import type { NodeProps } from "@xyflow/react";
import { Handle, Position } from "@xyflow/react";
import { useNodeClickAction } from "../hooks";
import { StatusBadge } from "../StatusBadge";
import type { AgentNodeData } from "../types";

/**
 * Circular agent node — icon in circle, label to the right.
 *
 * @param data - Node data (label, icon, status, etc.)
 */
const ADAPTIVE_AGENT_COLOR = '#e8720c';

function isAdaptiveAgent(d: AgentNodeData): boolean {
  const id = d.agentMapping?.agentId ?? '';
  const name = d.agentMapping?.agentName ?? '';
  return id === 'adaptive-agent-001' || id === 'orchestrator-001' || name === 'Adaptive Agent';
}

export function AgentNode({ data }: NodeProps) {
  const d = data as AgentNodeData;
  const adaptive = isAdaptiveAgent(d);
  const icon = adaptive ? 'codicon-symbol-event' : (d.icon ?? 'codicon-hubot');
  const iconColor = adaptive ? ADAPTIVE_AGENT_COLOR : d.iconColor;
  const handleClick = useNodeClickAction(data as Record<string, unknown>);

  const circleStyle = adaptive
    ? {
        background: `radial-gradient(circle at 30% 30%, rgba(232, 114, 12, 0.18) 0%, transparent 70%), var(--vscode-editorWidget-background)`,
        borderColor: ADAPTIVE_AGENT_COLOR,
      }
    : undefined;

  return (
    <div
      className="journey-circle-node journey-circle-node--default"
      onClick={handleClick}
    >
      <div className="journey-circle-node__circle" style={circleStyle}>
        <Handle type="target" position={Position.Left} id="left" />
        <span className={`codicon ${icon}`} style={iconColor ? { color: iconColor } : undefined} />
        <Handle type="source" position={Position.Right} id="right" />
        <StatusBadge status={d.status} />
      </div>
      <div className="journey-circle-node__label">
        {d.label ?? "Agent"}
      </div>
    </div>
  );
}
