import type { NodeProps } from "@xyflow/react";
import { Handle, Position } from "@xyflow/react";
import { useNodeAction, useNodeClickAction, useNodeRemoveAction } from "../hooks";
import { StatusBadge } from "../StatusBadge";

interface StepData {
  stepName?: string;
  phase?: string;
  stepDescription?: string;
  status?: string;
  [key: string]: unknown;
}

/** Step-level node — gold border, represents a concrete activity within a phase. */
export function StepNode({ data }: NodeProps) {
  const d = data as StepData;
  const handleAdd = useNodeAction(data as Record<string, unknown>);
  const handleRemove = useNodeRemoveAction(data as Record<string, unknown>);
  const handleClick = useNodeClickAction(data as Record<string, unknown>);

  return (
    <div className="journey-step-node" onClick={handleClick}>
      <Handle type="target" position={Position.Left} id="left" />
      <Handle type="target" position={Position.Top} id="top" className="journey-handle-vertical" />
      <button type="button" className="journey-step-node__remove-btn" aria-label="Remove step" onClick={(e) => { e.stopPropagation(); handleRemove(); }}>
        <span className="codicon codicon-trash" aria-hidden="true" />
      </button>
      <button type="button" className="journey-step-node__add-btn" aria-label="Add step" onClick={(e) => { e.stopPropagation(); handleAdd(); }}>
        <span className="codicon codicon-add" aria-hidden="true" />
      </button>

      <div className="journey-step-node__content">
        <span className="codicon codicon-layers journey-step-node__icon" />
        <div className="journey-step-node__label">
          {d.stepName ?? "Step"}
        </div>
      </div>

      <StatusBadge status={d.status} />

      <Handle type="source" position={Position.Right} id="right" />
      <Handle type="source" position={Position.Bottom} id="bottom" className="journey-handle-vertical" />
    </div>
  );
}
