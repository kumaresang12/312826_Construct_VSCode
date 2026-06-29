import React, { useCallback, useEffect, useRef, useState } from 'react';
import * as l10n from '@vscode/l10n';
import { vscode } from '../shared/vscode';
import type {
  AgentMapping,
  AgentSubTab,
  AlternateAgent,
  AssignedUser,
  AuditEventItem,
  AvailableFilters,
  ConfigTab,
  ConfigurationPanelProps,
  StepHistoryResponse,
  ToolMapping,
} from './types';

function getInitials(name: string): string {
  return name
    .split(/\s+/)
    .map((w) => w[0]?.toUpperCase() ?? '')
    .slice(0, 2)
    .join('');
}

function OverviewTab({ data, nodeId }: { data: Record<string, unknown>; nodeId: string }) {
  const [stepName, setStepName] = useState(
    (data.stepName as string) ?? (data.label as string) ?? ''
  );
  const [description, setDescription] = useState(
    (data.stepDescription as string) ?? (data.description as string) ?? ''
  );
  const [stepType, setStepType] = useState((data.stepType as string) ?? '');
  const [mapStep, setMapStep] = useState((data.mapStep as string) ?? '');

  useEffect(() => {
    setStepName((data.stepName as string) ?? (data.label as string) ?? '');
    setDescription((data.stepDescription as string) ?? (data.description as string) ?? '');
    setStepType((data.stepType as string) ?? '');
    setMapStep((data.mapStep as string) ?? '');
  }, [nodeId, data]);

  const handleSave = useCallback(() => {
    const changed: Record<string, unknown> = {};
    const origName = (data.stepName as string) ?? (data.label as string) ?? '';
    const origDesc = (data.stepDescription as string) ?? (data.description as string) ?? '';
    if (stepName !== origName) {
      changed.stepName = stepName;
    }
    if (description !== origDesc) {
      changed.stepDescription = description;
    }
    if (stepType !== ((data.stepType as string) ?? '')) {
      changed.stepType = stepType;
    }
    if (mapStep !== ((data.mapStep as string) ?? '')) {
      changed.mapStep = mapStep;
    }
    if (Object.keys(changed).length === 0) {
      return;
    }
    vscode.postMessage({ type: 'updateNodeRequest', nodeId, data: changed });
  }, [nodeId, data, stepName, description, stepType, mapStep]);

  return (
    <div className="config-tab-content">
      <div className="config-field">
        <label className="config-field__label">{l10n.t('Step Name')}</label>
        <input
          className="config-field__input"
          value={stepName}
          onChange={(e) => setStepName(e.target.value)}
          placeholder={l10n.t('Step name…')}
        />
      </div>
      <div className="config-field">
        <label className="config-field__label">{l10n.t('Description')}</label>
        <textarea
          className="config-field__textarea"
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          placeholder={l10n.t('Brief description…')}
          rows={3}
        />
      </div>
      <div className="config-field">
        <label className="config-field__label">{l10n.t('Step Type')}</label>
        <input
          className="config-field__input"
          value={stepType}
          onChange={(e) => setStepType(e.target.value)}
          placeholder={l10n.t('e.g. Research, Analysis…')}
        />
      </div>
      <div className="config-field">
        <label className="config-field__label">{l10n.t('Map Step')}</label>
        <input
          className="config-field__input"
          value={mapStep}
          onChange={(e) => setMapStep(e.target.value)}
          placeholder={l10n.t('Link to another step…')}
        />
      </div>
      <div className="config-field__actions">
        <button className="config-btn config-btn--primary" onClick={handleSave}>
          Save Changes
        </button>
      </div>
    </div>
  );
}

function AgentListView({
  mapping,
  nodeId,
  onViewDetail,
  alternates,
  workflowId,
  stepNumber,
  planVersion,
}: {
  mapping?: AgentMapping;
  nodeId: string;
  onViewDetail: (agent: AgentMapping) => void;
  alternates?: AlternateAgent[];
  workflowId?: string;
  stepNumber?: string;
  planVersion?: number;
}) {
  const handleRemoveMapping = useCallback(() => {
    vscode.postMessage({ type: 'removeAgentMappingRequest', nodeId });
  }, [nodeId]);

  const handleUseAlternate = useCallback(
    (selectedAgentId: string, selectedAgentName?: string) => {
      vscode.postMessage({
        type: 'useAlternateAgentRequest',
        nodeId,
        workflowId,
        stepNumber,
        selectedAgentId,
        selectedAgentName,
        planVersion,
      });
    },
    [nodeId, workflowId, stepNumber, planVersion]
  );

  return (
    <div className="config-tab-content">
      {/* ── Primary / currently assigned agent ── */}
      {mapping ? (
        <div className="agent-card agent-card--mapped">
          <div className="agent-card__header">
            <span className="codicon codicon-hubot agent-card__icon" />
            <div className="agent-card__info">
              <div className="agent-card__name">{mapping.agentName ?? mapping.agentId}</div>
              {mapping.category && <span className="agent-card__badge">{mapping.category}</span>}
              {mapping.rating !== undefined && (
                <span className="agent-card__rating">
                  <span className="codicon codicon-star-full" /> {mapping.rating}
                </span>
              )}
            </div>
          </div>
          <div className="agent-card__meta">
            {mapping.provider && <span className="agent-card__provider">{mapping.provider}</span>}
            {mapping.cost && <span className="agent-card__cost">{mapping.cost}</span>}
          </div>
          <div className="agent-card__actions">
            <button className="config-btn config-btn--danger" onClick={handleRemoveMapping}>
              Remove Mapping
            </button>
            <button
              className="config-btn config-btn--ghost"
              onClick={() => onViewDetail(mapping)}
              title={l10n.t('View details')}
            >
              <span className="codicon codicon-eye" />
            </button>
          </div>
        </div>
      ) : (
        <div className="agent-empty">
          <span className="codicon codicon-hubot agent-empty__icon" />
          <p className="agent-empty__text">{l10n.t('No agent mapped to this step.')}</p>
          <button
            className="config-btn config-btn--secondary"
            onClick={() => vscode.postMessage({ type: 'exploreExtensionsRequest', nodeId })}
          >
            Explore Agents
          </button>
        </div>
      )}

      {/* ── Alternate matches — always shown when available ── */}
      {alternates && alternates.length > 0 && (
        <>
          <div className="agent-section-label agent-section-label--secondary">
            Other Matching Agents
            <span className="agent-section-label__count">{alternates.length}</span>
          </div>
          {alternates.map((alt) => (
            <div key={alt.agentId} className="agent-card agent-card--alternate">
              <div className="agent-card__header">
                <span className="codicon codicon-hubot agent-card__icon agent-card__icon--secondary" />
                <div className="agent-card__info">
                  <div className="agent-card__name">{alt.agentName ?? alt.agentId}</div>
                  {alt.provider && <span className="agent-card__badge">{alt.provider}</span>}
                  {alt.score !== undefined && (
                    <span className="agent-card__score">
                      CI Score: {Math.round(alt.score * 100)}%
                    </span>
                  )}
                </div>
              </div>

              {alt.justification && (
                <div className="agent-card__justification">{alt.justification}</div>
              )}

              {alt.skills && alt.skills.length > 0 && (
                <div className="agent-card__skills">
                  {alt.skills.slice(0, 4).map((s) => (
                    <span key={s} className="agent-card__skill-tag">
                      {s}
                    </span>
                  ))}
                  {alt.skills.length > 4 && (
                    <span className="agent-card__skill-tag agent-card__skill-tag--more">
                      +{alt.skills.length - 4}
                    </span>
                  )}
                </div>
              )}

              <div className="agent-card__actions">
                <button
                  className="config-btn config-btn--secondary agent-card__use-btn"
                  onClick={() => handleUseAlternate(alt.agentId, alt.agentName)}
                  title={l10n.t('Use this agent for this step')}
                >
                  <span className="codicon codicon-arrow-swap" />
                  Use This Agent
                </button>
              </div>
            </div>
          ))}
        </>
      )}
    </div>
  );
}

function AgentDetailView({
  agent,
  nodeId,
  onBack,
}: {
  agent: AgentMapping;
  nodeId: string;
  onBack: () => void;
}) {
  const [subTab, setSubTab] = useState<AgentSubTab>('profile');
  const [provider, setProvider] = useState(agent.provider ?? '');
  const [model, setModel] = useState(agent.model ?? '');

  const handleSaveModel = useCallback(() => {
    vscode.postMessage({
      type: 'mapAgentRequest',
      nodeId,
      agentId: agent.agentId,
      agentName: agent.agentName,
      provider: provider || undefined,
      model: model || undefined,
    });
  }, [nodeId, agent, provider, model]);

  const handleRemoveMapping = useCallback(() => {
    vscode.postMessage({ type: 'removeAgentMappingRequest', nodeId });
  }, [nodeId]);

  return (
    <div className="config-tab-content">
      <div className="agent-detail__header">
        <button className="config-btn config-btn--ghost" onClick={onBack}>
          <span className="codicon codicon-arrow-left" />
        </button>
        <div className="agent-detail__title">
          <span className="agent-card__name">{agent.agentName ?? agent.agentId}</span>
          {agent.category && <span className="agent-card__badge">{agent.category}</span>}
          {agent.rating !== undefined && (
            <span className="agent-card__rating">
              <span className="codicon codicon-star-full" /> {agent.rating}
            </span>
          )}
        </div>
      </div>
      <div className="agent-detail__meta">
        {agent.provider && <span className="agent-card__provider">{agent.provider}</span>}
        {agent.cost && <span className="agent-card__cost">{agent.cost}</span>}
      </div>

      <div className="config-subtabs">
        <button
          className={`config-subtab ${subTab === 'profile' ? 'config-subtab--active' : ''}`}
          onClick={() => setSubTab('profile')}
        >
          Profile
        </button>
        <button
          className={`config-subtab ${subTab === 'model' ? 'config-subtab--active' : ''}`}
          onClick={() => setSubTab('model')}
        >
          Model
        </button>
      </div>

      {subTab === 'profile' && (
        <div className="agent-profile">
          <div className="config-field">
            <label className="config-field__label">{l10n.t('About')}</label>
            <p className="agent-profile__about">{agent.about ?? 'No description available.'}</p>
          </div>
        </div>
      )}

      {subTab === 'model' && (
        <div className="agent-model">
          <div className="config-field">
            <label className="config-field__label">{l10n.t('Provider')}</label>
            <input
              className="config-field__input"
              value={provider}
              onChange={(e) => setProvider(e.target.value)}
              placeholder={l10n.t('e.g. Google, OpenAI…')}
            />
          </div>
          <div className="config-field">
            <label className="config-field__label">{l10n.t('Actual Model')}</label>
            <input
              className="config-field__input"
              value={model}
              onChange={(e) => setModel(e.target.value)}
              placeholder={l10n.t('e.g. Gemini, GPT-4…')}
            />
          </div>
          <div className="config-field__actions">
            <button className="config-btn config-btn--primary" onClick={handleSaveModel}>
              Save Model
            </button>
          </div>
        </div>
      )}

      <div className="config-field__actions" style={{ marginTop: 12 }}>
        <button className="config-btn config-btn--danger" onClick={handleRemoveMapping}>
          Remove Mapping
        </button>
      </div>
    </div>
  );
}

function AgentTab({ data, nodeId }: { data: Record<string, unknown>; nodeId: string }) {
  const [detailAgent, setDetailAgent] = useState<AgentMapping | null>(null);

  const mapping = data.agentMapping as AgentMapping | undefined;
  const alternates = (data.alternateAgents ?? []) as AlternateAgent[];
  const workflowId = data.workflowId as string | undefined;
  const stepNumber = data.stepNumber as string | undefined;
  const planVersion = data.planVersion as number | undefined;

  if (detailAgent) {
    return (
      <AgentDetailView agent={detailAgent} nodeId={nodeId} onBack={() => setDetailAgent(null)} />
    );
  }

  return (
    <AgentListView
      mapping={mapping}
      nodeId={nodeId}
      onViewDetail={setDetailAgent}
      alternates={alternates}
      workflowId={workflowId}
      stepNumber={stepNumber}
      planVersion={planVersion}
    />
  );
}

function ToolsTab({ data, nodeId }: { data: Record<string, unknown>; nodeId: string }) {
  const mapping = data.toolMapping as ToolMapping | undefined;

  const handleRemoveMapping = useCallback(() => {
    vscode.postMessage({ type: 'removeToolMappingRequest', nodeId });
  }, [nodeId]);

  return (
    <div className="config-tab-content">
      {mapping ? (
        <div className="agent-card agent-card--mapped">
          <div className="agent-card__header">
            <span className="codicon codicon-tools agent-card__icon" />
            <div className="agent-card__info">
              <div className="agent-card__name">{mapping.toolName ?? mapping.toolId}</div>
              {mapping.serverName && (
                <span className="agent-card__badge">{mapping.serverName}</span>
              )}
            </div>
          </div>
          {mapping.description && (
            <div className="agent-card__meta">
              <span className="agent-card__provider">{mapping.description}</span>
            </div>
          )}
          <div className="agent-card__actions">
            <button className="config-btn config-btn--danger" onClick={handleRemoveMapping}>
              Remove Mapping
            </button>
          </div>
        </div>
      ) : (
        <div className="agent-empty">
          <span className="codicon codicon-tools agent-empty__icon" />
          <p className="agent-empty__text">{l10n.t('No tool mapped to this step.')}</p>
          <button
            className="config-btn config-btn--secondary"
            onClick={() => vscode.postMessage({ type: 'exploreExtensionsRequest', nodeId })}
          >
            Explore Tools
          </button>
        </div>
      )}
    </div>
  );
}

function UsersTab({ data, nodeId }: { data: Record<string, unknown>; nodeId: string }) {
  const [userName, setUserName] = useState('');
  const [role, setRole] = useState('');
  const users = (data.assignedUsers as AssignedUser[]) ?? [];

  const handleAdd = useCallback(() => {
    const trimmed = userName.trim();
    if (!trimmed) {
      return;
    }
    vscode.postMessage({
      type: 'addUserRequest',
      nodeId,
      userName: trimmed,
      role: role.trim() || undefined,
    });
    setUserName('');
    setRole('');
  }, [nodeId, userName, role]);

  const handleRemove = useCallback(
    (name: string) => {
      vscode.postMessage({ type: 'removeUserRequest', nodeId, userName: name });
    },
    [nodeId]
  );

  return (
    <div className="config-tab-content">
      <div className="users-add">
        <div className="config-field">
          <label className="config-field__label">{l10n.t('Add Users')}</label>
          <input
            className="config-field__input"
            value={userName}
            onChange={(e) => setUserName(e.target.value)}
            placeholder={l10n.t('Add email, names…')}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                handleAdd();
              }
            }}
          />
        </div>
        <div className="config-field">
          <label className="config-field__label">{l10n.t('Role')}</label>
          <input
            className="config-field__input"
            value={role}
            onChange={(e) => setRole(e.target.value)}
            placeholder={l10n.t('e.g. Owner, Contributor…')}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                handleAdd();
              }
            }}
          />
        </div>
        <button
          className="config-btn config-btn--primary"
          onClick={handleAdd}
          disabled={!userName.trim()}
          style={{ opacity: userName.trim() ? 1 : 0.4 }}
        >
          Add
        </button>
      </div>

      {users.length > 0 ? (
        <div className="users-list">
          {users.map((u, i) => (
            <div className="user-row" key={`${u.name}-${i}`}>
              <div className="user-avatar">{getInitials(u.name)}</div>
              <div className="user-info">
                <div className="user-name">{u.name}</div>
                {u.role && <div className="user-role">{u.role}</div>}
              </div>
              <button
                className="config-btn config-btn--ghost user-remove"
                onClick={() => handleRemove(u.name)}
                title={l10n.t('Remove user')}
              >
                <span className="codicon codicon-close" />
              </button>
            </div>
          ))}
        </div>
      ) : (
        <div className="users-empty">
          <span className="codicon codicon-person users-empty__icon" />
          <p className="users-empty__text">{l10n.t('No users assigned.')}</p>
        </div>
      )}
    </div>
  );
}

// ── History tab constants ──────────────────────────────────────────────────

const HISTORY_SECTIONS = [
  { id: 'all',       label: 'All',       color: undefined        },
  { id: 'agent',     label: 'Agent',     color: '#3B82F6'        },
  { id: 'tool',      label: 'Tool',      color: '#06B6D4'        },
  { id: 'prompt',    label: 'Prompt',    color: '#A855F7'        },
  { id: 'execution', label: 'Execution', color: '#F59E0B'        },
  { id: 'artifact',  label: 'Artifact',  color: '#10B981'        },
] as const;

function getBadgeClass(section: string): string {
  const map: Record<string, string> = {
    agent:     'history-badge history-badge--agent',
    tool:      'history-badge history-badge--tool',
    prompt:    'history-badge history-badge--prompt',
    execution: 'history-badge history-badge--execution',
    artifact:  'history-badge history-badge--artifact',
    overview:  'history-badge history-badge--overview',
  };
  return map[section] ?? 'history-badge history-badge--overview';
}

function getSectionLabel(section: string): string {
  return section.charAt(0).toUpperCase() + section.slice(1);
}

const SECTION_COLORS: Record<string, string> = {
  agent:     '#3B82F6',
  tool:      '#06B6D4',
  prompt:    '#A855F7',
  execution: '#F59E0B',
  artifact:  '#10B981',
  overview:  '#94A3B8',
};

type ExecState = 'in-progress' | 'completed' | 'failed';

function getExecState(activityType: string): { state: ExecState; label: string } {
  if (activityType === 'step.execution.failed')   { return { state: 'failed',      label: 'Failed'      }; }
  if (activityType === 'step.artifact.generated') { return { state: 'completed',   label: 'Completed'   }; }
  return { state: 'in-progress', label: 'In Progress' };
}

function buildDescription(event: AuditEventItem): string {
  const d = event.event_data;
  switch (event.activity_type) {
    case 'agent.assigned':
      return `${String(d.agent_name ?? d.agent_id ?? 'Agent')} assigned${d.provider ? ` via ${String(d.provider)}` : ''}.`;
    case 'agent.reassigned':
      return `Agent reassigned to ${String(d.agent_name ?? d.agent_id ?? 'new agent')}.`;
    case 'agent.removed':
      return 'Agent mapping removed from this step.';
    case 'step.tools.updated':
      return d.action === 'removed'
        ? 'Tool mapping removed from this step.'
        : `${String(d.tool_name ?? d.tool_id ?? 'Tool')} added to the agent toolset.`;
    case 'prompt.updated':
      return (d.description as string | undefined) ?? 'System prompt updated.';
    case 'step.configuration.updated': {
      const fields = (d.changed_fields as string[] | undefined) ?? [];
      const name  = d.stepName as string | undefined;
      const desc  = d.stepDescription as string | undefined;
      const mod   = d.modification as string | undefined;
      if (name && desc) { return `Step name updated to "${name}" and description updated.`; }
      if (name)         { return `Step name updated to "${name}".`; }
      if (desc)         { return 'Step description updated.'; }
      if (mod)          { return mod; }
      if (fields.length){ return `Step ${fields.join(', ')} updated.`; }
      return 'Step configuration updated.';
    }
    case 'step.execution.started':
    case 'step.execution.failed':
    case 'step.artifact.generated':
      return '';  // status is shown via the exec state badge, not a text description
    default:
      return event.summary;
  }
}

function getSecondaryInfo(event: AuditEventItem): string | undefined {
  const d = event.event_data;
  if (event.activity_type.startsWith('agent.') && d.agent_name) { return d.agent_name as string; }
  if (event.activity_type === 'step.tools.updated' && d.tool_name) { return d.tool_name as string; }
  return undefined;
}

function formatTimestamp(ts: string): string {
  const d = new Date(ts);
  const time  = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const month = d.toLocaleString('default', { month: 'short' });
  return `${time} · ${month} ${d.getDate()}`;
}

function HistoryTab({ nodeId, journeyId }: { nodeId: string; journeyId?: string }) {
  const [events, setEvents]   = useState<AuditEventItem[]>([]);
  const [total, setTotal]     = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError]     = useState<string | null>(null);
  const [activeSection, setActiveSection] = useState<string>('all');
  const [q, setQ]             = useState('');
  const searchTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const fetchHistory = useCallback((section: string, query: string) => {
    if (!nodeId) { return; }
    setLoading(true);
    setError(null);
    vscode.postMessage({
      type: 'history:fetch',
      stepId: nodeId,
      journeyId,
      filters: {
        ...(section !== 'all' ? { sections: [section] } : {}),
        ...(query ? { q: query } : {}),
        sort: 'desc',
        limit: 50,
        offset: 0,
      },
    });
  }, [nodeId, journeyId]);

  useEffect(() => {
    fetchHistory('all', '');
    setActiveSection('all');
    setQ('');
  }, [nodeId]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const handler = (event: MessageEvent) => {
      const msg = event.data as { type: string; stepId?: string; data?: StepHistoryResponse; error?: string };
      if (msg.type === 'history:data' && msg.stepId === nodeId) {
        setLoading(false);
        if (msg.data) { setEvents(msg.data.events); setTotal(msg.data.total); }
      }
      if (msg.type === 'history:error' && msg.stepId === nodeId) {
        setLoading(false);
        setError(msg.error ?? 'Failed to load history');
      }

    };
    window.addEventListener('message', handler);
    return () => window.removeEventListener('message', handler);
  }, [nodeId]);

  const handleSectionChange = useCallback((section: string) => {
    setActiveSection(section);
    fetchHistory(section, q);
  }, [fetchHistory, q]);

  const handleSearchChange = useCallback((value: string) => {
    setQ(value);
    if (searchTimer.current) { clearTimeout(searchTimer.current); }
    searchTimer.current = setTimeout(() => { fetchHistory(activeSection, value); }, 300);
  }, [fetchHistory, activeSection]);

  return (
    <div className="config-tab-content history-pane">
      {/* ── Header: pill tabs + search ── */}
      <div className="history-header">
        <div className="history-tabs">
          {HISTORY_SECTIONS.map(s => (
            <button
              key={s.id}
              className={`history-tab-pill${activeSection === s.id ? ' history-tab-pill--active' : ''}`}
              onClick={() => handleSectionChange(s.id)}
            >
              {s.color && <span className="history-tab-pill__dot" style={{ background: s.color }} />}
              {s.label}
            </button>
          ))}
        </div>
        <div className="history-search-wrap">
          <span className="codicon codicon-search history-search-icon" />
          <input
            className="history-search"
            type="text"
            placeholder={l10n.t('Search history…')}
            value={q}
            onChange={e => handleSearchChange(e.target.value)}
          />
        </div>
      </div>

      {/* ── Event list ── */}
      {loading && (
        <div className="history-empty">
          <span className="codicon codicon-loading history-empty__icon" />
          <p className="history-empty__text">{l10n.t('Loading…')}</p>
        </div>
      )}
      {error && !loading && (
        <div className="history-empty">
          <span className="codicon codicon-warning history-empty__icon" />
          <p className="history-empty__text">{error}</p>
        </div>
      )}
      {!loading && !error && events.length === 0 && (
        <div className="history-empty">
          <span className="codicon codicon-history history-empty__icon" />
          <p className="history-empty__text">{l10n.t('No activity yet.')}</p>
        </div>
      )}
      {!loading && !error && events.length > 0 && (
        <div className="history-event-list">
          {events.map(e => {
            const secondary = getSecondaryInfo(e);
            return (
              <div className="history-event-card" key={e.event_id}>
                <span
                  className="history-timeline-dot"
                  style={{ background: SECTION_COLORS[e.section] ?? '#94A3B8' }}
                />
                <div className="history-event-card__title-row">
                  <span className="history-event-card__title">{e.summary}</span>
                  <span className={getBadgeClass(e.section)}>{getSectionLabel(e.section)}</span>
                </div>
                <div className="history-event-card__actor-row">
                  <span className="codicon codicon-account history-event-card__icon" />
                  <span className="history-event-card__actor">{e.actor.username ?? e.actor.user_id}</span>
                  {secondary && (
                    <>
                      <span className="history-event-card__sep">·</span>
                      <span className="history-event-card__secondary">{secondary}</span>
                    </>
                  )}
                  <span className="history-event-card__sep">·</span>
                  <span className="codicon codicon-clock history-event-card__icon" />
                  <span className="history-event-card__time">{formatTimestamp(e.timestamp)}</span>
                </div>
                {(e.section === 'execution' || e.section === 'artifact') && (() => {
                  const es = getExecState(e.activity_type);
                  const artifactFile = e.section === 'artifact' ? (e.event_data.artifact_file as string | undefined) : undefined;
                  return (
                    <div className="history-event-card__exec-row">
                      <span className={`history-exec-state history-exec-state--${es.state}`}>{es.label}</span>
                      {artifactFile && (
                        <>
                          <span className="history-event-card__sep">·</span>
                          <span className="history-event-card__artifact">{artifactFile}</span>
                        </>
                      )}
                    </div>
                  );
                })()}
                {buildDescription(e) && (
                  <div className="history-event-card__desc">{buildDescription(e)}</div>
                )}
              </div>
            );
          })}
          {total > events.length && (
            <p className="history-total-note">
              {l10n.t('Showing {0} of {1} events', events.length, total)}
            </p>
          )}
        </div>
      )}
    </div>
  );
}

const TABS: { id: ConfigTab; label: string; icon: string }[] = [
  { id: 'overview', label: 'Overview', icon: 'codicon-info' },
  { id: 'agent', label: 'Agent', icon: 'codicon-hubot' },
  { id: 'tools', label: 'Tools', icon: 'codicon-tools' },
  { id: 'users', label: 'Users', icon: 'codicon-person' },
  { id: 'history', label: 'History', icon: 'codicon-history' },
];

export function ConfigurationPanel({
  nodeId,
  nodeType,
  nodeData,
  onClose,
}: ConfigurationPanelProps) {
  const [activeTab, setActiveTab] = useState<ConfigTab>('overview');

  useEffect(() => {
    setActiveTab('overview');
  }, [nodeId]);

  const label = (nodeData.stepName as string) ?? (nodeData.label as string) ?? nodeType;
  const workflowId = nodeData.workflowId as string | undefined;

  const hasAgentMapping = !!nodeData.agentMapping;
  const hasToolMapping = !!nodeData.toolMapping;

  const isTabDisabled = (tabId: ConfigTab): boolean => {
    if (tabId === 'agent' && hasToolMapping) {
      return true;
    }
    if (tabId === 'tools' && hasAgentMapping) {
      return true;
    }
    return false;
  };

  return (
    <div
      className="configuration-panel"
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          onClose();
        }
      }}
    >
      <div className="configuration-panel__header">
        <div className="configuration-panel__header-left">
          <span className="codicon codicon-settings-gear configuration-panel__icon" />
          <div className="configuration-panel__titles">
            <span className="configuration-panel__title">{l10n.t('Configuration')}</span>
            <span className="configuration-panel__subtitle">{label}</span>
          </div>
        </div>
        <div className="configuration-panel__header-right">
          <button
            className="config-btn config-btn--secondary"
            onClick={() => vscode.postMessage({ type: 'exploreExtensionsRequest', nodeId })}
          >
            {l10n.t('Explore Extensions')}
          </button>
          <button className="config-btn config-btn--ghost" onClick={onClose} title={l10n.t('Close')}>
            <span className="codicon codicon-close" />
          </button>
        </div>
      </div>

      <div className="configuration-panel__body">
        <div className="configuration-panel__sidebar">
          {TABS.map((tab) => {
            const disabled = isTabDisabled(tab.id);
            return (
              <button
                key={tab.id}
                className={`config-sidebar-tab ${activeTab === tab.id ? 'config-sidebar-tab--active' : ''} ${disabled ? 'config-sidebar-tab--disabled' : ''}`}
                onClick={() => {
                  if (!disabled) {
                    setActiveTab(tab.id);
                  }
                }}
                disabled={disabled}
                title={disabled ? 'Remove the existing mapping to enable this tab' : undefined}
              >
                <span className={`codicon ${tab.icon} config-sidebar-tab__icon`} />
                <span className="config-sidebar-tab__label">{tab.label}</span>
                {activeTab === tab.id && (
                  <span className="codicon codicon-chevron-right config-sidebar-tab__arrow" />
                )}
              </button>
            );
          })}
        </div>

        <div className="configuration-panel__content">
          {activeTab === 'overview' && <OverviewTab data={nodeData} nodeId={nodeId} />}
          {activeTab === 'agent' && <AgentTab data={nodeData} nodeId={nodeId} />}
          {activeTab === 'tools' && <ToolsTab data={nodeData} nodeId={nodeId} />}
          {activeTab === 'users' && <UsersTab data={nodeData} nodeId={nodeId} />}
          {activeTab === 'history' && <HistoryTab nodeId={nodeId} journeyId={workflowId} />}
        </div>
      </div>
    </div>
  );
}
