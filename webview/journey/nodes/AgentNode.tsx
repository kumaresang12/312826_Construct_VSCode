import type { NodeProps } from "@xyflow/react";
import { Handle, Position } from "@xyflow/react";
import * as l10n from '@vscode/l10n';
import { isAdaptiveAgent } from '../../../shared/agent-utils';
import { useNodeClickAction } from "../hooks";
import { StatusBadge } from "../StatusBadge";
import type { AgentNodeData } from "../types";

/**
 * Circular agent node — icon in circle, label to the right.
 *
 * @param data - Node data (label, icon, status, etc.)
 */
const ADAPTIVE_AGENT_COLOR = '#f2c94c';

export function AgentNode({ data }: NodeProps) {
  const d = data as AgentNodeData;
  const adaptive = isAdaptiveAgent(d);
  const icon = adaptive ? 'codicon-symbol-event' : (d.icon ?? 'codicon-hubot');
  const iconColor = adaptive ? ADAPTIVE_AGENT_COLOR : d.iconColor;
  const handleClick = useNodeClickAction(data as Record<string, unknown>);

  const circleStyle = adaptive
    ? {
        background: `radial-gradient(circle at 30% 30%, rgba(242, 201, 76, 0.18) 0%, transparent 70%), var(--vscode-editorWidget-background)`,
        borderColor: ADAPTIVE_AGENT_COLOR,
        animation: 'adaptiveAgentPulse 7s ease-in-out infinite',
        boxShadow: `0 0 0 0 ${ADAPTIVE_AGENT_COLOR}`,
      }
    : undefined;

  return (
    <div
      className="journey-circle-node journey-circle-node--default"
      onClick={handleClick}
      style={{ cursor: adaptive ? 'pointer' : 'default' }}
      title={adaptive ? l10n.t('Click to configure Adaptive Agent') : undefined}
    >
      <div className="journey-circle-node__circle" style={circleStyle}>
        <Handle type="target" position={Position.Left} id="left" />
        <span className={`codicon ${icon}`} style={iconColor ? { color: iconColor } : undefined} />
        <Handle type="source" position={Position.Right} id="right" />
        <StatusBadge status={d.status} />
      </div>
      <div className="journey-circle-node__label">
        {d.label ?? l10n.t('Agent')}
      </div>
    </div>
  );
}
