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
const GEN_WIZARD_NAMESPACE = 'gen_wizard_proxy';

function getGenWizardIcon(agentId: string): string {
  if (agentId.startsWith('planner-gwp-'))  { return 'codicon-list-tree'; }
  if (agentId.startsWith('codegen-gwp-'))  { return 'codicon-file-code'; }
  if (agentId.startsWith('builder-gwp-'))  { return 'codicon-package'; }
  if (agentId.startsWith('tester-gwp-'))   { return 'codicon-beaker'; }
  return 'codicon-hubot';
}

export function AgentNode({ data }: NodeProps) {
  const d = data as AgentNodeData;
  const agentId = d.agentMapping?.agentId ?? '';
  // Detect gen_wizard_proxy agents by namespace (set when built from execution_payload)
  // or by agent ID pattern (-gwp- suffix) as a fallback when namespace is not propagated.
  const isGenWizard =
    d.agentMapping?.namespace === GEN_WIZARD_NAMESPACE ||
    agentId.includes('-gwp-');
  const icon = isGenWizard ? getGenWizardIcon(agentId) : (d.icon ?? 'codicon-hubot');
  const handleClick = useNodeClickAction(data as Record<string, unknown>);

  return (
    <div
      className={`journey-circle-node${isGenWizard ? ' journey-circle-node--gen-wizard' : ' journey-circle-node--default'}`}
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
