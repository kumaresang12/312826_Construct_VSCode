import type { NodeProps } from '@xyflow/react';
import { Handle, Position } from '@xyflow/react';
import * as l10n from '@vscode/l10n';
import { useNodeClickAction, usePhaseAddAction, usePhaseRemoveAction } from '../hooks';
import { StatusBadge } from '../StatusBadge';

interface PhaseData {
  stepName?: string;
  phase?: string;
  subPhase?: string;
  stepDescription?: string;
  status?: string;
  [key: string]: unknown;
}

/** Phase-level node — teal border, represents a top-level journey stage. */
export function PhaseNode({ data }: NodeProps) {
  const d = data as PhaseData;
  const handleClick = useNodeClickAction(data as Record<string, unknown>);
  const handleAddPhase = usePhaseAddAction(data as Record<string, unknown>);
  const handleRemovePhase = usePhaseRemoveAction(data as Record<string, unknown>);
  const isSubPhase = typeof d.subPhase === 'string' && !d.phase;
  const className = isSubPhase
    ? 'journey-phase-node journey-phase-node--subphase'
    : 'journey-phase-node';

  return (
    <div className={className} onClick={handleClick}>
      <Handle type="target" position={Position.Top} id="top" className="journey-handle-vertical" />
      <Handle type="target" position={Position.Left} id="left" />

      {/* Add/Remove phase buttons — only on top-level phase nodes, not sub-phases */}
      {!isSubPhase && (
        <>
          <button
            type="button"
            className="journey-phase-node__remove-btn"
            aria-label={l10n.t('Remove phase "{0}"', d.stepName ?? l10n.t('Phase'))}
            title={l10n.t('Remove phase "{0}"', d.stepName ?? l10n.t('Phase'))}
            onClick={(e) => {
              e.stopPropagation();
              handleRemovePhase();
            }}
          >
            <span className="codicon codicon-trash" aria-hidden="true" />
          </button>
          <button
            type="button"
            className="journey-phase-node__add-btn"
            aria-label={l10n.t('Add phase after "{0}"', d.stepName ?? l10n.t('Phase'))}
            title={l10n.t('Add phase after "{0}"', d.stepName ?? l10n.t('Phase'))}
            onClick={(e) => {
              e.stopPropagation();
              handleAddPhase();
            }}
          >
            <span className="codicon codicon-add" aria-hidden="true" />
          </button>
        </>
      )}

      <div className="journey-phase-node__content">
        <span
          className={`codicon ${isSubPhase ? 'codicon-git-branch' : 'codicon-layers'} journey-phase-node__icon`}
        />
        <div className="journey-phase-node__label">{d.stepName ?? 'Phase'}</div>
      </div>

      {isSubPhase && <div className="journey-phase-node__meta">Sub-Phase</div>}

      <StatusBadge status={d.status} />

      <Handle type="source" position={Position.Right} id="right" />
      <Handle
        type="source"
        position={Position.Bottom}
        id="bottom"
        className="journey-handle-vertical"
      />
    </div>
  );
}
