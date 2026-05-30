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
export function AgentNode({ data }: NodeProps) {
  const d = data as AgentNodeData;
  const icon = d.icon ?? 'codicon-hubot';
  const handleClick = useNodeClickAction(data as Record<string, unknown>);

  return (
    <div
      className="journey-circle-node journey-circle-node--default"
      onClick={handleClick}
    >
      <div className="journey-circle-node__circle">
        <Handle type="target" position={Position.Left} id="left" />
        <span className={`codicon ${icon}`} />
        <Handle type="source" position={Position.Right} id="right" />
        <StatusBadge status={d.status} />
      </div>
      <div className="journey-circle-node__label">
        {d.label ?? "Agent"}
      </div>
    </div>
  );
}
