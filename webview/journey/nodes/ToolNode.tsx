import type { NodeProps } from '@xyflow/react';
import { Handle, Position } from '@xyflow/react';
import { useNodeClickAction } from '../hooks';
import { StatusBadge } from '../StatusBadge';
import type { ToolNodeData } from '../types';

/**
 * Circular tool node — rendered like AgentNode but with a distinct teal colour
 * to differentiate tool assignments from agent assignments.
 */
export function ToolNode({ data }: NodeProps) {
  const d = data as ToolNodeData;
  const icon = d.icon ?? 'codicon-tools';
  const handleClick = useNodeClickAction(data as Record<string, unknown>);

  return (
    <div className="journey-circle-node journey-circle-node--tool" onClick={handleClick}>
      <div className="journey-circle-node__circle">
        <Handle type="target" position={Position.Left} id="left" />
        <span className={`codicon ${icon}`} />
        <Handle type="source" position={Position.Right} id="right" />
        <StatusBadge status={d.status} />
      </div>
      <div className="journey-circle-node__label">{d.label ?? 'Tool'}</div>
    </div>
  );
}
