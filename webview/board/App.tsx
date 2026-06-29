/**
 * Board webview — renders a `.board` JSON document as a kanban-style board.
 *
 * Layout:
 *   Board title
 *   Phase row (collapsible)
 *     └── SubPhase column  ×N   (horizontal scroll)
 *           └── Activity card ×N  (expandable)
 *
 * @module board/App
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as l10n from '@vscode/l10n';
import { ConfigurationPanel } from '../journey/ConfigurationPanel';
import { vscode } from '../shared/vscode';
import { LOADING_BOARD_WORKFLOW_ID } from '../../shared/chat-protocol';
import { OrbitLoader } from './OrbitLoader';
import { isAdaptiveAgent } from '../../shared/agent-utils';

// ---------------------------------------------------------------------------
// Types  (mirroring board-schema.ts — kept inline to avoid host-side imports)
// ---------------------------------------------------------------------------

type ActivityStatus = 'yet_to_start' | 'in_progress' | 'completed' | 'failed';

interface BoardAgent {
  agentId?: string;
  agentName?: string;
  agentType?: string;
}

interface AlternateAgent {
  agentId: string;
  agentName?: string;
  provider?: string;
  skills?: string[];
  score?: number;
  justification?: string;
}

interface BoardActivity {
  id: string;
  stepNumber?: string;
  name: string;
  description?: string;
  status: ActivityStatus;
  skills?: string[];
  agent?: BoardAgent;
  toolName?: string;
  alternateAgents?: AlternateAgent[];
}

interface BoardSubPhase {
  id: string;
  name: string;
  description?: string;
  status: ActivityStatus;
  activities: BoardActivity[];
}

interface AddStepDraft {
  phaseName: string;
  subPhaseName: string;
  stepName: string;
  stepDescription: string;
}

interface DeleteStepDraft {
  phaseName: string;
  subPhaseName: string;
  activity: BoardActivity;
}

interface ModifyStepDraft {
  phaseName: string;
  subPhaseName: string;
  activity: BoardActivity;
  modificationDescription: string;
  attachment: { filename: string; contentType: string; content: string } | null;
}

interface AddPhaseDraft {
  phaseName: string;
  phaseDescription: string;
  /** The phase after which the new one is inserted. null = insert at beginning. undefined = append at end. */
  insertAfterPhaseName: string | null | undefined;
}

interface DeletePhaseDraft {
  phaseName: string;
}

interface SelectedActivity {
  activity: BoardActivity;
  phaseName: string;
  subPhaseName: string;
}

interface BoardPhase {
  id: string;
  name: string;
  description?: string;
  status: ActivityStatus;
  subPhases: BoardSubPhase[];
}

interface BoardDocument {
  version: 1;
  workflowId: string;
  planVersion?: number;
  title: string;
  description?: string;
  createdAt: string;
  phases: BoardPhase[];
}

// ---------------------------------------------------------------------------
// Status helpers
// ---------------------------------------------------------------------------

const STATUS_LABEL: Record<ActivityStatus, () => string> = {
  yet_to_start: () => l10n.t('Not Started'),
  in_progress: () => l10n.t('In Progress'),
  completed: () => l10n.t('Completed'),
  failed: () => l10n.t('Failed'),
};

function StatusChip({ status }: { status: ActivityStatus }) {
  const label = Object.prototype.hasOwnProperty.call(STATUS_LABEL, status)
    ? STATUS_LABEL[status]()
    : status;
  return (
    <span className={`board-status board-status--${status.replace(/_/g, '-')}`}>
      {label}
    </span>
  );
}

// ---------------------------------------------------------------------------
// Activity card
// ---------------------------------------------------------------------------

function ActivityCard({
  activity,
  onRemove,
  onConfigure,
  onModify,
}: {
  activity: BoardActivity;
  onRemove: (activity: BoardActivity) => void;
  onConfigure: (activity: BoardActivity) => void;
  onModify: (activity: BoardActivity) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const toggle = useCallback(() => setExpanded((v) => !v), []);

  const hasDetail =
    activity.description ||
    activity.agent?.agentName ||
    activity.toolName ||
    (activity.skills && activity.skills.length > 0);
  const hasAdaptiveAgentAssigned =
    !!activity.agent?.agentId &&
    ['adaptive-agent-001', 'orchestrator-001'].includes(activity.agent.agentId);

  return (
    <div className={`board-activity${expanded ? ' board-activity--expanded' : ''}${hasAdaptiveAgentAssigned ? ' board-activity--adaptive' : ''}`}>
      <div className="board-activity__header" onClick={hasDetail ? toggle : undefined}>
        <span className="board-activity__name">{activity.name}</span>
        <div className="board-activity__header-right">
          <button
            className="board-activity__icon-btn"
            title={l10n.t('Modify step')}
            onClick={(e) => {
              e.stopPropagation();
              onModify(activity);
            }}
            aria-label={`Modify ${activity.name}`}
          >
            <span className="codicon codicon-edit" />
          </button>
          <button
            className="board-activity__icon-btn"
            title={l10n.t('Configure step')}
            onClick={(e) => {
              e.stopPropagation();
              onConfigure(activity);
            }}
            aria-label={`Configure ${activity.name}`}
          >
            <span 
              className="codicon codicon-robot" 
              style={hasAdaptiveAgentAssigned ? { animation: 'gearIconPulse 7s ease-in-out infinite', color: '#f2c94c' } : undefined}
            />
          </button>
          <button
            className="board-activity__icon-btn"
            title={l10n.t('Remove step')}
            onClick={(e) => {
              e.stopPropagation();
              onRemove(activity);
            }}
            aria-label={`Remove ${activity.name}`}
          >
            <span className="codicon codicon-trash" />
          </button>
          <StatusChip status={activity.status} />
          {hasDetail && (
            <span
              className={`codicon ${expanded ? 'codicon-chevron-up' : 'codicon-chevron-down'} board-activity__chevron`}
            />
          )}
        </div>
      </div>

      {expanded && (
        <div className="board-activity__body">
          {activity.description && (
            <p className="board-activity__description">{activity.description}</p>
          )}

          {activity.agent?.agentName && (
            <div className="board-activity__meta-row">
              <span className="codicon codicon-robot board-activity__meta-icon" />
              <span className="board-activity__meta-label">{l10n.t('Agent')}</span>
              <span className="board-activity__meta-value">
                {activity.agent.agentName}
                {activity.agent.agentType && (
                  <span className="board-activity__meta-sub"> · {activity.agent.agentType}</span>
                )}
              </span>
            </div>
          )}

          {activity.toolName && (
            <div className="board-activity__meta-row">
              <span className="codicon codicon-tools board-activity__meta-icon" />
              <span className="board-activity__meta-label">{l10n.t('Tool')}</span>
              <span className="board-activity__meta-value">{activity.toolName}</span>
            </div>
          )}

          {activity.skills && activity.skills.length > 0 && (
            <div className="board-activity__skills">
              {activity.skills.map((s) => (
                <span key={s} className="board-activity__skill-tag">
                  {s}
                </span>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// SubPhase column
// ---------------------------------------------------------------------------

function SubPhaseColumn({
  phaseName,
  subPhase,
  index,
  onAddStep,
  onRemoveStep,
  onConfigureStep,
  onModifyStep,
}: {
  phaseName: string;
  subPhase: BoardSubPhase;
  index: number;
  onAddStep: (phaseName: string, subPhaseName: string) => void;
  onRemoveStep: (phaseName: string, subPhaseName: string, activity: BoardActivity) => void;
  onConfigureStep: (phaseName: string, subPhaseName: string, activity: BoardActivity) => void;
  onModifyStep: (phaseName: string, subPhaseName: string, activity: BoardActivity) => void;
}) {
  return (
    <div className="board-subphase">
      <div className="board-subphase__header">
        <span className="board-subphase__number">Sub Phase {index}</span>
        <span className="codicon codicon-git-branch board-subphase__icon" />
        <span className="board-subphase__name">{subPhase.name}</span>
        <span className="board-subphase__count">{subPhase.activities.length}</span>
        <button
          className="board-subphase__add-btn"
          title={l10n.t('Add step')}
          aria-label={l10n.t('Add step in "{0}"', subPhase.name)}
          onClick={() => onAddStep(phaseName, subPhase.name)}
        >
          <span className="codicon codicon-add" />
        </button>
      </div>
      <div className="board-subphase__cards">
        {subPhase.activities.length === 0 ? (
          <div className="board-subphase__empty">{l10n.t('No activities')}</div>
        ) : (
          subPhase.activities.map((act) => (
            <ActivityCard
              key={act.id}
              activity={act}
              onRemove={(activity) => onRemoveStep(phaseName, subPhase.name, activity)}
              onConfigure={(activity) => onConfigureStep(phaseName, subPhase.name, activity)}
              onModify={(activity) => onModifyStep(phaseName, subPhase.name, activity)}
            />
          ))
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Phase row (collapsible)
// ---------------------------------------------------------------------------

// Canvas-matching phase accent colours — cycles for each phase row
const PHASE_ACCENT_COLORS = ['#46afb8', '#f59e0b', '#8b5cf6', '#ec4899'];
const PHASE_ACCENT_HOVER  = ['#80cbc4', '#fbbf24', '#a78bfa', '#f472b6'];
const PHASE_ACCENT_SHADOW = [
  'rgba(70,175,184,0.25)',
  'rgba(245,158,11,0.25)',
  'rgba(139,92,246,0.25)',
  'rgba(236,72,153,0.25)',
];

function PhaseRow({
  phase,
  phaseIndex,
  defaultOpen,
  onAddStep,
  onRemoveStep,
  onConfigureStep,
  onModifyStep,
  onRemovePhase,
  onAddPhaseAfter,
}: {
  phase: BoardPhase;
  phaseIndex: number;
  defaultOpen: boolean;
  onAddStep: (phaseName: string, subPhaseName: string) => void;
  onRemoveStep: (phaseName: string, subPhaseName: string, activity: BoardActivity) => void;
  onConfigureStep: (phaseName: string, subPhaseName: string, activity: BoardActivity) => void;
  onModifyStep: (phaseName: string, subPhaseName: string, activity: BoardActivity) => void;
  onRemovePhase: (phaseName: string) => void;
  onAddPhaseAfter: (phaseName: string) => void;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const toggle = useCallback(() => setOpen((v) => !v), []);

  const colorIdx = phaseIndex % PHASE_ACCENT_COLORS.length;
  const accentColor = PHASE_ACCENT_COLORS[colorIdx];
  const accentHover = PHASE_ACCENT_HOVER[colorIdx];
  const accentShadow = PHASE_ACCENT_SHADOW[colorIdx];

  const allActivities = phase.subPhases.flatMap((s) => s.activities);
  const totalActivities = allActivities.length;

  // Derive phase status from activity statuses:
  // - all completed or skipped → completed
  // - any failed               → failed
  // - any in_progress or at least one completed → in_progress
  // - otherwise                → yet_to_start
  const derivedPhaseStatus = ((): ActivityStatus => {
    if (totalActivities === 0) {
      return phase.status;
    }
    const statuses = allActivities.map((a) => a.status);
    if (statuses.every((s) => s === 'completed')) {
      return 'completed';
    }
    if (statuses.some((s) => s === 'failed')) {
      return 'failed';
    }
    if (statuses.some((s) => s === 'in_progress' || s === 'completed')) {
      return 'in_progress';
    }
    return 'yet_to_start';
  })();

  // Count unique agents across all activities in this phase
  const uniqueAgentNames = new Set<string>();
  for (const sub of phase.subPhases) {
    for (const act of sub.activities) {
      const name = act.agent?.agentName ?? act.agent?.agentId;
      if (name) {
        uniqueAgentNames.add(name);
      }
    }
  }
  const totalAgents = uniqueAgentNames.size;

  return (
    <div
      className={`board-phase${open ? ' board-phase--open' : ''}`}
      style={
        {
          '--phase-accent': accentColor,
          '--phase-accent-hover': accentHover,
          '--phase-accent-shadow': accentShadow,
        } as React.CSSProperties
      }
    >
      <div className="board-phase__header-row">
        <button className="board-phase__header" onClick={toggle} aria-expanded={open}>
          <span
            className={`codicon ${open ? 'codicon-chevron-down' : 'codicon-chevron-right'} board-phase__chevron`}
          />
          <span className="codicon codicon-layers board-phase__icon" />
          <span className="board-phase__name">{phase.name}</span>
          <div className="board-phase__header-right">
            <span className="board-phase__count">
              {String(phase.subPhases.length).padStart(2, '0')} Sub-Phases ·{' '}
              {String(totalActivities).padStart(2, '0')} Activities
              {totalAgents > 0 && <> · {String(totalAgents).padStart(2, '0')} Agents</>}
            </span>
            <StatusChip status={derivedPhaseStatus} />
          </div>
        </button>
        <button
          className="board-phase__delete-btn"
          title={l10n.t('Remove phase "{0}"', phase.name)}
          aria-label={l10n.t('Remove phase "{0}"', phase.name)}
          onClick={(e) => {
            e.stopPropagation();
            onRemovePhase(phase.name);
          }}
        >
          <span className="codicon codicon-trash" />
        </button>
        <button
          className="board-phase__add-after-btn"
          title={l10n.t('Add a new phase after "{0}"', phase.name)}
          aria-label={l10n.t('Add a new phase after "{0}"', phase.name)}
          onClick={(e) => {
            e.stopPropagation();
            onAddPhaseAfter(phase.name);
          }}
        >
          <span className="codicon codicon-add" />
        </button>
      </div>

      {open && (
        <div className="board-phase__body">
          {phase.subPhases.length === 0 ? (
            <div className="board-phase__empty">{l10n.t('No sub-phases')}</div>
          ) : (
            <div className="board-phase__columns">
              {phase.subPhases.map((sub, i) => (
                <SubPhaseColumn
                  key={sub.id}
                  phaseName={phase.name}
                  subPhase={sub}
                  index={i + 1}
                  onAddStep={onAddStep}
                  onRemoveStep={onRemoveStep}
                  onConfigureStep={onConfigureStep}
                  onModifyStep={onModifyStep}
                />
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Root App
// ---------------------------------------------------------------------------

export function App() {
  const [board, setBoard] = useState<BoardDocument | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useState<AddStepDraft | null>(null);
  const [deleteDraft, setDeleteDraft] = useState<DeleteStepDraft | null>(null);
  const [modifyDraft, setModifyDraft] = useState<ModifyStepDraft | null>(null);
  const modifyFileInputRef = useRef<HTMLInputElement>(null);
  const [modifyAttachmentError, setModifyAttachmentError] = useState<string | null>(null);
  const [addPhaseDraft, setAddPhaseDraft] = useState<AddPhaseDraft | null>(null);
  const [deletePhaseDraft, setDeletePhaseDraft] = useState<DeletePhaseDraft | null>(null);
  const [selectedActivity, setSelectedActivity] = useState<SelectedActivity | null>(null);
  // True while the user has paused execution (stop sent, activities still in_progress).
  const [isPaused, setIsPaused] = useState(false);
  const [executionBlockedInfo, setExecutionBlockedInfo] = useState<{
    unmappedSteps: string[];
    message: string;
  } | null>(null);
  const [adaptiveAgentBlockedInfo, setAdaptiveAgentBlockedInfo] = useState<{
    adaptiveSteps: string[];
    adaptiveStepCount: number;
    workflowId: string;
    executionPayload: Record<string, unknown>;
    message: string;
  } | null>(null);
  // Set to true when the extension host broadcasts sign-out; shows a lock screen.
  const [authRequired, setAuthRequired] = useState(false);
  // Toggle between kanban board view and embedded journey graph view.
  const [activeView, setActiveView] = useState<'board' | 'journey'>('board');
  const ready = useRef(false);

  // switchView is kept for React state sync (active button highlight on board side).
  // The actual CSS class toggle + construct:journeyShow dispatch is handled by the
  // plain-JS toggle bar in the HTML so it works independently of React.
  const switchView = useCallback((view: 'board' | 'journey') => {
    setActiveView(view);
  }, []);

  // Keep React activeView state in sync with the plain-JS toggle bar.
  useEffect(() => {
    const handler = () => setActiveView('journey');
    const handlerBack = () => setActiveView('board');
    window.addEventListener('construct:journeyShow', handler);
    // Listen for board button click (re-dispatched from the HTML bar if needed)
    return () => {
      window.removeEventListener('construct:journeyShow', handler);
    };
  }, []);

  const openAddStep = useCallback((phaseName: string, subPhaseName: string) => {
    setDraft({ phaseName, subPhaseName, stepName: '', stepDescription: '' });
  }, []);

  const closeAddStep = useCallback(() => setDraft(null), []);

  const submitAddStep = useCallback(() => {
    if (!draft) {
      return;
    }
    const stepName = draft.stepName.trim();
    const stepDescription = draft.stepDescription.trim();
    if (!stepName || !stepDescription) {
      return;
    }
    vscode.postMessage({
      type: 'addStepRequest',
      phaseName: draft.phaseName,
      subPhaseName: draft.subPhaseName,
      stepName,
      stepDescription,
    });
    closeAddStep();
  }, [closeAddStep, draft]);

  const removeStep = useCallback(
    (phaseName: string, subPhaseName: string, activity: BoardActivity) => {
      setDeleteDraft({ phaseName, subPhaseName, activity });
    },
    []
  );

  const closeDeleteStep = useCallback(() => setDeleteDraft(null), []);

  const openModifyStep = useCallback(
    (phaseName: string, subPhaseName: string, activity: BoardActivity) => {
      setModifyDraft({ phaseName, subPhaseName, activity, modificationDescription: '', attachment: null });
      setModifyAttachmentError(null);
    },
    []
  );

  const closeModifyStep = useCallback(() => {
    setModifyDraft(null);
    setModifyAttachmentError(null);
  }, []);

  const submitModifyStep = useCallback(() => {
    if (!modifyDraft) {
      return;
    }
    const modificationDescription = modifyDraft.modificationDescription.trim();
    if (!modificationDescription) {
      return;
    }
    vscode.postMessage({
      type: 'modifyStepRequest',
      phaseName: modifyDraft.phaseName,
      subPhaseName: modifyDraft.subPhaseName,
      stepId: modifyDraft.activity.id,
      stepName: modifyDraft.activity.name,
      modificationDescription,
      ...(modifyDraft.attachment ? { attachment: modifyDraft.attachment } : {}),
    });
    closeModifyStep();
  }, [modifyDraft, closeModifyStep]);

  const openConfigure = useCallback(
    (phaseName: string, subPhaseName: string, activity: BoardActivity) => {
      // Check if this activity has an adaptive agent assigned
      const agentMapping = activity.agent?.agentId
        ? {
            agentId: activity.agent.agentId,
            agentName: activity.agent.agentName,
            agentType: activity.agent.agentType,
          }
        : undefined;

      if (agentMapping && isAdaptiveAgent({ agentMapping })) {
        // Open admin panel for adaptive agent configuration
        vscode.postMessage({
          type: 'openAdminPanel',
          nodeId: activity.id,
          nodeData: {
            stepName: activity.name,
            stepDescription: activity.description ?? '',
            stepType: activity.agent?.agentType ?? '',
            stepNumber: activity.stepNumber ?? '',
            workflowId: board?.workflowId ?? '',
            planVersion: board?.planVersion,
            agentMapping,
            toolMapping: activity.toolName ? { toolId: activity.toolName, toolName: activity.toolName } : undefined,
            alternateAgents: activity.alternateAgents ?? [],
          },
        });
        return;
      }

      // Regular configuration panel for non-adaptive agents
      setSelectedActivity({ activity, phaseName, subPhaseName });
    },
    [board]
  );

  const closeConfig = useCallback(() => setSelectedActivity(null), []);

  const configNodeData = useMemo<Record<string, unknown>>(() => {
    if (!selectedActivity) {
      return {};
    }
    const act = selectedActivity.activity;
    return {
      stepName: act.name,
      stepDescription: act.description ?? '',
      stepType: act.agent?.agentType ?? '',
      stepNumber: act.stepNumber ?? '',
      workflowId: board?.workflowId ?? '',
      planVersion: board?.planVersion,
      agentMapping: act.agent?.agentId
        ? {
            agentId: act.agent.agentId,
            agentName: act.agent.agentName,
            agentType: act.agent.agentType,
          }
        : undefined,
      toolMapping: act.toolName ? { toolId: act.toolName, toolName: act.toolName } : undefined,
      alternateAgents: act.alternateAgents ?? [],
    };
  }, [selectedActivity]);

  // Activities that have neither a primary agent nor a tool — block execution.
  const unmappedActivities = useMemo(() => {
    if (!board) {
      return [];
    }
    return board.phases
      .flatMap((p) => p.subPhases)
      .flatMap((s) => s.activities)
      .filter((a) => !a.agent?.agentId && !a.toolName);
  }, [board]);

  // Derive the execute button state from the activity statuses on the board.
  // isPaused: user clicked Pause — activities are still in_progress in the doc.
  // 'complete' only fires when every activity is truly 'completed' (shows Re-Run).
  const executeButtonState = useMemo<'idle' | 'running' | 'paused' | 'complete' | 'failed'>(() => {
    if (!board) {
      return 'idle';
    }
    const activities = board.phases.flatMap((p) => p.subPhases).flatMap((s) => s.activities);
    if (activities.some((a) => a.status === 'failed')) {
      return 'failed';
    }
    if (activities.some((a) => a.status === 'in_progress')) {
      return isPaused ? 'paused' : 'running';
    }
    // Paused between steps: the workflow halted after one phase completed but
    // before the next phase started, so no activity is in_progress.  If isPaused
    // is true and there are still yet_to_start activities, show Resume rather
    // than Execute so the user can continue from the board button.
    if (isPaused && activities.some((a) => a.status === 'yet_to_start')) {
      return 'paused';
    }
    if (activities.length > 0 && activities.every((a) => a.status === 'completed')) {
      return 'complete';
    }
    return 'idle';
  }, [board, isPaused]);

  const confirmDeleteStep = useCallback(() => {
    if (!deleteDraft) {
      return;
    }
    vscode.postMessage({
      type: 'removeStepRequest',
      phaseName: deleteDraft.phaseName,
      subPhaseName: deleteDraft.subPhaseName,
      stepId: deleteDraft.activity.id,
      stepName: deleteDraft.activity.name,
    });
    closeDeleteStep();
  }, [deleteDraft, closeDeleteStep]);

  const openAddPhase = useCallback((insertAfterPhaseName?: string | null) => {
    setAddPhaseDraft({ phaseName: '', phaseDescription: '', insertAfterPhaseName });
  }, []);

  const closeAddPhase = useCallback(() => setAddPhaseDraft(null), []);

  const submitAddPhase = useCallback(() => {
    if (!addPhaseDraft) {
      return;
    }
    const phaseName = addPhaseDraft.phaseName.trim();
    const phaseDescription = addPhaseDraft.phaseDescription.trim();
    if (!phaseName) {
      return;
    }
    vscode.postMessage({
      type: 'addPhaseRequest',
      phaseName,
      phaseDescription,
      insertAfterPhaseName: addPhaseDraft.insertAfterPhaseName,
    });
    closeAddPhase();
  }, [addPhaseDraft, closeAddPhase]);

  const removePhase = useCallback((phaseName: string) => {
    setDeletePhaseDraft({ phaseName });
  }, []);

  const closeDeletePhase = useCallback(() => setDeletePhaseDraft(null), []);

  const confirmDeletePhase = useCallback(() => {
    if (!deletePhaseDraft) {
      return;
    }
    vscode.postMessage({
      type: 'removePhaseRequest',
      phaseName: deletePhaseDraft.phaseName,
    });
    closeDeletePhase();
  }, [deletePhaseDraft, closeDeletePhase]);

  useEffect(() => {
    const handler = (event: MessageEvent) => {
      const msg = event.data as {
        type: string;
        target?: 'board' | 'journey';
        content?: string;
        unmappedSteps?: string[];
        message?: string;
        adaptiveSteps?: string[];
        adaptiveStepCount?: number;
        workflowId?: string;
        executionPayload?: Record<string, unknown>;
      };
      const isBoardTarget = msg.target === 'board' || msg.target === undefined;
      if (msg.type === 'boardLoading' && isBoardTarget) {
        setIsLoading(true);
        setError(null);
        setExecutionBlockedInfo(null);
        setAdaptiveAgentBlockedInfo(null);
        return;
      }
      if (msg.type === 'update' && isBoardTarget && msg.content) {
        try {
          const parsed = JSON.parse(msg.content) as BoardDocument;
          setBoard(parsed);
          setIsLoading(false);
          setError(null);
          // Clear any backend-reported blocked state on board refresh.
          setExecutionBlockedInfo(null);
          setAdaptiveAgentBlockedInfo(null);
        } catch {
          setIsLoading(false);
          setError(l10n.t('Failed to parse board file.'));
        }
      }
      if (msg.type === 'executionBlocked' && isBoardTarget) {
        setIsLoading(false);
        setExecutionBlockedInfo({
          unmappedSteps: msg.unmappedSteps ?? [],
          message: msg.message ?? l10n.t('Execution blocked: assign mappings for all steps first.'),
        });
      }
      if (msg.type === 'adaptiveAgentBlocked' && isBoardTarget) {
        setIsLoading(false);
        setAdaptiveAgentBlockedInfo({
          adaptiveSteps: msg.adaptiveSteps ?? [],
          adaptiveStepCount: msg.adaptiveStepCount ?? 0,
          workflowId: msg.workflowId ?? '',
          executionPayload: msg.executionPayload ?? {},
          message: l10n.t('Execution blocked: the steps below have an adaptive agent as their primary assignment. Assign a concrete agent to each step before executing.'),
        });
      }
      // Sent by the extension whenever execution starts or is paused from any source
      // (board button OR chat cancel button) so isPaused is always in sync.
      if (msg.type === 'executionStateChanged') {
        const s = (msg as { state?: string }).state;
        if (s === 'paused') {
          setIsPaused(true);
        }
        if (s === 'running') {
          setIsPaused(false);
        }
      }
      // Journey PhaseNode ➕ button: provider resolves the position and sends this back
      // so the board modal can collect the phase name/description from the user.
      if (msg.type === 'openAddPhaseModal' && isBoardTarget) {
        const after = (msg as { insertAfterPhaseName?: string | null }).insertAfterPhaseName;
        openAddPhase(after);
      }
      // Sign-out broadcast from the extension host — show lock screen so project
      // data is no longer visible after the session ends.
      if (msg.type === 'authRequired') {
        setAuthRequired(true);
      }
      // Sign-in broadcast from the extension host — unlock the board so project
      // data is visible again after successful authentication.
      if (msg.type === 'authSignedIn') {
        setAuthRequired(false);
      }
    };
    window.addEventListener('message', handler);

    if (!ready.current) {
      ready.current = true;
      vscode.postMessage({ type: 'ready' });
    }

    return () => window.removeEventListener('message', handler);
  }, [openAddPhase]);

  // Localized helpers for the execute button (keep per-state labels + icons)
  const getExecuteTitle = () => {
    if (unmappedActivities.length > 0) {
      return l10n.t('Assign an agent or tool to all steps before execution');
    }
    switch (executeButtonState) {
      case 'running':
        return l10n.t('Pause the workflow');
      case 'paused':
        return l10n.t('Resume the workflow');
      case 'complete':
        return l10n.t('Re-run the workflow from the beginning');
      case 'failed':
        return l10n.t('One or more steps failed — click to retry');
      default:
        return l10n.t('Execute workflow');
    }
  };

  const getExecuteLabel = () => {
    switch (executeButtonState) {
      case 'running':
        return l10n.t('Pause');
      case 'paused':
        return l10n.t('Resume');
      case 'complete':
        return l10n.t('Re-Run');
      case 'failed':
        return l10n.t('Retry');
      default:
        return l10n.t('Execute');
    }
  };

  const getExecuteIcon = () => {
    switch (executeButtonState) {
      case 'running':
        return <span className="codicon codicon-debug-pause" />;
      case 'paused':
        return <span className="codicon codicon-play" />;
      case 'complete':
        return <span className="codicon codicon-refresh" />;
      case 'failed':
        return <span className="codicon codicon-warning" />;
      default:
        return <span className="codicon codicon-run" />;
    }
  };

  if (authRequired) {
    return (
      <div className="board-signed-out">
        <span className="codicon codicon-lock board-signed-out__icon" />
        <p className="board-signed-out__title">{l10n.t('Session ended')}</p>
        <p className="board-signed-out__body">
          {l10n.t('You have been signed out. Please sign in via the chat panel to continue.')}
        </p>
      </div>
    );
  }

  if (error) {
    return <div className="board-error">{error}</div>;
  }

  if (!board || isLoading || board.workflowId === LOADING_BOARD_WORKFLOW_ID) {
    return <OrbitLoader />;
  }

  return (
    <div className="board-root">
      {/* ── Scrollable board area (header + phases) ── */}
      <div className="board-scroll-area">
      {/* ── Header ── */}
      <div className="board-header">
        <div className="board-header__title-row">
          <span className="codicon codicon-project board-header__icon" />
          <h1 className="board-header__title">{board.title}</h1>

          {/* Toggle is rendered by the plain-JS bar in the HTML (#construct-toggle-bar) */}

            <button
              className={`board-execute-btn board-execute-btn--${executeButtonState}${unmappedActivities.length > 0 ? ' board-execute-btn--disabled' : ''}`}
              disabled={unmappedActivities.length > 0}
              title={getExecuteTitle()}
              onClick={() => {
                if (unmappedActivities.length > 0) return;
                if (executeButtonState === 'running') {
                  setIsPaused(true);
                  vscode.postMessage({ type: 'pauseRequest', workflowId: board.workflowId });
                } else if (executeButtonState === 'paused') {
                  setIsPaused(false);
                  vscode.postMessage({ type: 'resumeRequest', workflowId: board.workflowId });
                } else {
                  setIsPaused(false);
                  vscode.postMessage({ type: 'executeRequest', workflowId: board.workflowId, planVersion: board.planVersion });
                }
              }}
            >
              {getExecuteIcon()}
              {getExecuteLabel()}
            </button>
        </div>
        {board.description && <p className="board-header__description">{board.description}</p>}
        <div className="board-header__meta">
          <span className="board-header__meta-item">
            <span className="codicon codicon-circuit-board" /> {board.workflowId}
          </span>
          <span className="board-header__meta-item">
            <span className="codicon codicon-calendar" />{' '}
            {new Date(board.createdAt).toLocaleString()}
          </span>
          <span className="board-header__meta-item">
            <span className="codicon codicon-layers" /> {board.phases.length} phase
            {board.phases.length !== 1 ? 's' : ''}
          </span>
        </div>
      </div>

      {/* ── Phases ── */}
      {unmappedActivities.length > 0 && (
        <div className="board-unmapped-banner">
          <span className="codicon codicon-warning board-unmapped-banner__icon" />
          <span className="board-unmapped-banner__text">
            {l10n.t('Assign an agent or tool to all steps before execution.')}
          </span>
          <span className="board-unmapped-banner__steps">
            {l10n.t('Unmapped:')} {unmappedActivities.map((a) => a.name).join(', ')}
          </span>
        </div>
      )}
      {executionBlockedInfo && (
        <div className="board-blocked-banner">
          <span className="codicon codicon-error board-blocked-banner__icon" />
          <span className="board-blocked-banner__text">{executionBlockedInfo.message}</span>
          {executionBlockedInfo.unmappedSteps.length > 0 && (
            <span className="board-blocked-banner__steps">
              {executionBlockedInfo.unmappedSteps.join(', ')}
            </span>
          )}
          <button
            className="board-blocked-banner__dismiss"
            onClick={() => setExecutionBlockedInfo(null)}
            aria-label={l10n.t('Dismiss')}
          >
            <span className="codicon codicon-close" />
          </button>
        </div>
      )}
      {adaptiveAgentBlockedInfo && (
        <div className="board-blocked-banner">
          <span className="codicon codicon-error board-blocked-banner__icon" />
          <span className="board-blocked-banner__text">{adaptiveAgentBlockedInfo.message}</span>
          {adaptiveAgentBlockedInfo.adaptiveSteps.length > 0 && (
            <span className="board-blocked-banner__steps">
              {adaptiveAgentBlockedInfo.adaptiveSteps.join(', ')}
            </span>
          )}
          <button
            className="board-blocked-banner__dismiss"
            onClick={() => setAdaptiveAgentBlockedInfo(null)}
            aria-label={l10n.t('Dismiss')}
          >
            <span className="codicon codicon-close" />
          </button>
        </div>
      )}
      <div className="board-phases">
        {board.phases.length === 0 ? (
          <div className="board-empty">{l10n.t('No phases in this board.')}</div>
        ) : (
          <>
            {board.phases.map((phase, i) => (
              <React.Fragment key={phase.id}>
                <PhaseRow
                  phase={phase}
                  phaseIndex={i}
                  defaultOpen={i === 0}
                  onAddStep={openAddStep}
                  onRemoveStep={removeStep}
                  onConfigureStep={openConfigure}
                  onModifyStep={openModifyStep}
                  onRemovePhase={removePhase}
                  onAddPhaseAfter={openAddPhase}
                />
              </React.Fragment>
            ))}
            {/* Add Phase at end */}
            <button
              className="board-phase__add-footer-btn"
              onClick={() => openAddPhase(board.phases[board.phases.length - 1]?.name)}
            >
              <span className="codicon codicon-add" />
              Add Phase
            </button>
          </>
        )}
      </div>
      {/* ── End scrollable board area ── */}
      </div>

      {selectedActivity && (
        <div className="board-config-overlay">
          <ConfigurationPanel
            nodeId={selectedActivity.activity.id}
            nodeType="stepNode"
            nodeData={configNodeData}
            onClose={closeConfig}
          />
        </div>
      )}

      {deleteDraft && (
        <div className="board-modal__backdrop" onClick={closeDeleteStep}>
          <div className="board-modal" onClick={(e) => e.stopPropagation()}>
            <div className="board-modal__title">{l10n.t('Remove Step')}</div>
            <div className="board-modal__context">
              {deleteDraft.phaseName} · {deleteDraft.subPhaseName}
            </div>
            <div className="board-modal__label">{l10n.t('Step Name')}</div>
            <div className="board-modal__delete-stepname">{deleteDraft.activity.name}</div>
            <div className="board-modal__actions">
              <button
                className="board-modal__btn board-modal__btn--secondary"
                onClick={closeDeleteStep}
              >
                {l10n.t('No, Keep It')}
              </button>
              <button
                className="board-modal__btn board-modal__btn--danger"
                onClick={confirmDeleteStep}
              >
                {l10n.t('Yes, Remove')}
              </button>
            </div>
          </div>
        </div>
      )}

      {deletePhaseDraft && (
        <div className="board-modal__backdrop" onClick={closeDeletePhase}>
          <div className="board-modal" onClick={(e) => e.stopPropagation()}>
            <div className="board-modal__title">{l10n.t('Remove Phase')}</div>
            <div className="board-modal__label">{l10n.t('Phase Name')}</div>
            <div className="board-modal__delete-stepname">{deletePhaseDraft.phaseName}</div>
            <p className="board-modal__warning">
              {l10n.t('All sub-phases and steps inside this phase will also be removed.')}
            </p>
            <div className="board-modal__actions">
              <button
                className="board-modal__btn board-modal__btn--secondary"
                onClick={closeDeletePhase}
              >
                {l10n.t('No, Keep It')}
              </button>
              <button
                className="board-modal__btn board-modal__btn--danger"
                onClick={confirmDeletePhase}
              >
                {l10n.t('Yes, Remove')}
              </button>
            </div>
          </div>
        </div>
      )}

      {addPhaseDraft && (
        <div className="board-modal__backdrop" onClick={closeAddPhase}>
          <div className="board-modal" onClick={(e) => e.stopPropagation()}>
            <div className="board-modal__title">{l10n.t('Add Phase')}</div>
            <div className="board-modal__context">
              {addPhaseDraft.insertAfterPhaseName === null
                ? l10n.t('Inserting at the beginning')
                : addPhaseDraft.insertAfterPhaseName !== undefined
                  ? l10n.t('Inserting after "{0}"', addPhaseDraft.insertAfterPhaseName)
                  : l10n.t('Appending at the end')}
            </div>

            <label className="board-modal__label" htmlFor="board-phase-name">
              {l10n.t('Phase Name')}
            </label>
            <input
              id="board-phase-name"
              className="board-modal__input"
              value={addPhaseDraft.phaseName}
              onChange={(e) =>
                setAddPhaseDraft((prev) => (prev ? { ...prev, phaseName: e.target.value } : prev))
              }
              placeholder={l10n.t('e.g. Phase 4: Scale & Optimise')}
              autoFocus
            />

            <label className="board-modal__label" htmlFor="board-phase-desc">
              {l10n.t('Description')}
            </label>
            <textarea
              id="board-phase-desc"
              className="board-modal__textarea"
              value={addPhaseDraft.phaseDescription}
              onChange={(e) =>
                setAddPhaseDraft((prev) =>
                  prev ? { ...prev, phaseDescription: e.target.value } : prev
                )
              }
              rows={4}
              placeholder={l10n.t('Describe the goal of this phase')}
            />

            <div className="board-modal__actions">
              <button
                className="board-modal__btn board-modal__btn--secondary"
                onClick={closeAddPhase}
              >
                {l10n.t('Cancel')}
              </button>
              <button
                className="board-modal__btn board-modal__btn--primary"
                onClick={submitAddPhase}
                disabled={!addPhaseDraft.phaseName.trim()}
              >
                {l10n.t('Add Phase')}
              </button>
            </div>
          </div>
        </div>
      )}

      {modifyDraft && (
        <div className="board-modal__backdrop" onClick={closeModifyStep}>
          <div className="board-modal" onClick={(e) => e.stopPropagation()}>
            <div className="board-modal__title">{l10n.t('Modify Step')}</div>
            <div className="board-modal__context">
              {modifyDraft.phaseName} · {modifyDraft.subPhaseName} · <strong>{modifyDraft.activity.name}</strong>
            </div>

            <label className="board-modal__label" htmlFor="board-modify-desc">
              {l10n.t('Describe your modification')}
            </label>
            <textarea
              id="board-modify-desc"
              className="board-modal__textarea"
              value={modifyDraft.modificationDescription}
              onChange={(e) =>
                setModifyDraft((prev) =>
                  prev ? { ...prev, modificationDescription: e.target.value } : prev
                )
              }
              rows={5}
              placeholder={l10n.t('e.g. Also validate null values and log errors to the audit trail')}
              autoFocus
            />

            {/* Hidden file input */}
            <input
              ref={modifyFileInputRef}
              type="file"
              accept=".txt,.md,.markdown"
              style={{ display: 'none' }}
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (!file) { return; }
                const ext = file.name.split('.').pop()?.toLowerCase() ?? '';
                if (!['txt', 'md', 'markdown'].includes(ext)) {
                  setModifyAttachmentError(l10n.t('Only .txt and .md files are supported.'));
                  e.target.value = '';
                  return;
                }
                setModifyAttachmentError(null);
                const reader = new FileReader();
                reader.onload = (ev) => {
                  const content = ev.target?.result as string;
                  setModifyDraft((prev) =>
                    prev
                      ? { ...prev, attachment: { filename: file.name, contentType: file.type || 'text/plain', content } }
                      : prev
                  );
                };
                reader.readAsText(file, 'utf-8');
                e.target.value = '';
              }}
            />

            {modifyAttachmentError && (
              <div className="board-modal__attach-error">{modifyAttachmentError}</div>
            )}

            {modifyDraft.attachment ? (
              <div className="board-modal__attachment-pill">
                <span className="codicon codicon-file board-modal__attachment-icon" />
                <span className="board-modal__attachment-name">{modifyDraft.attachment.filename}</span>
                <button
                  className="board-modal__attachment-remove"
                  onClick={() => setModifyDraft((prev) => prev ? { ...prev, attachment: null } : prev)}
                  title={l10n.t('Remove attachment')}
                  aria-label={l10n.t('Remove attachment')}
                >
                  <span className="codicon codicon-close" />
                </button>
              </div>
            ) : (
              <div className="board-modal__attach-row">
                <button
                  className="board-modal__attach-btn"
                  onClick={() => modifyFileInputRef.current?.click()}
                  title={l10n.t('Attach a text file')}
                  aria-label={l10n.t('Attach a text file')}
                >
                  <span className="codicon codicon-add" />
                  {l10n.t('Attach file')}
                </button>
              </div>
            )}

            <div className="board-modal__actions">
              <button
                className="board-modal__btn board-modal__btn--secondary"
                onClick={closeModifyStep}
              >
                {l10n.t('Cancel')}
              </button>
              <button
                className="board-modal__btn board-modal__btn--primary"
                onClick={submitModifyStep}
                disabled={!modifyDraft.modificationDescription.trim()}
              >
                {l10n.t('Submit')}
              </button>
            </div>
          </div>
        </div>
      )}

      {draft && (
        <div className="board-modal__backdrop" onClick={closeAddStep}>
          <div className="board-modal" onClick={(e) => e.stopPropagation()}>
            <div className="board-modal__title">{l10n.t('Add Step')}</div>
            <div className="board-modal__context">
              {draft.phaseName} · {draft.subPhaseName}
            </div>

            <label className="board-modal__label" htmlFor="board-step-name">
              {l10n.t('Step Name')}
            </label>
            <input
              id="board-step-name"
              className="board-modal__input"
              value={draft.stepName}
              onChange={(e) =>
                setDraft((prev) => (prev ? { ...prev, stepName: e.target.value } : prev))
              }
              placeholder={l10n.t('e.g. Excel Data Integration')}
            />

            <label className="board-modal__label" htmlFor="board-step-desc">
              {l10n.t('Description')}
            </label>
            <textarea
              id="board-step-desc"
              className="board-modal__textarea"
              value={draft.stepDescription}
              onChange={(e) =>
                setDraft((prev) => (prev ? { ...prev, stepDescription: e.target.value } : prev))
              }
              rows={5}
              placeholder={l10n.t('Describe what this step should do')}
            />

            <div className="board-modal__actions">
              <button
                className="board-modal__btn board-modal__btn--secondary"
                onClick={closeAddStep}
              >
                {l10n.t('Cancel')}
              </button>
              <button
                className="board-modal__btn board-modal__btn--primary"
                onClick={submitAddStep}
                disabled={!draft.stepName.trim() || !draft.stepDescription.trim()}
              >
                {l10n.t('Add Step')}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
