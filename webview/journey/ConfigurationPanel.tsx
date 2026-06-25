import { useCallback, useEffect, useState } from 'react';
import * as l10n from '@vscode/l10n';
import { vscode } from '../shared/vscode';
import type {
  AgentMapping,
  AlternateAgent,
  AssignedUser,
  ConfigTab,
  ConfigurationPanelProps,
  HistoryEntry,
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
          {l10n.t('Save Changes')}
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
    (selectedAgentId: string) => {
      vscode.postMessage({
        type: 'useAlternateAgentRequest',
        workflowId,
        stepNumber,
        selectedAgentId,
        planVersion,
      });
    },
    [workflowId, stepNumber, planVersion]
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
              {l10n.t('Remove Mapping')}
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
            {l10n.t('Explore Agents')}
          </button>
        </div>
      )}

      {/* ── Alternate matches — always shown when available ── */}
      {alternates && alternates.length > 0 && (
        <>
          <div className="agent-section-label agent-section-label--secondary">
            {l10n.t('Other Matching Agents')}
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
                      {l10n.t('CI Score: {0}%', Math.round(alt.score * 100))}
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
                  onClick={() => handleUseAlternate(alt.agentId)}
                  title={l10n.t('Use this agent for this step')}
                >
                  <span className="codicon codicon-arrow-swap" />
                  {l10n.t('Use This Agent')}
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
  const [provider, setProvider] = useState(agent.provider ?? '');
  const [model, setModel] = useState(agent.model ?? '');
  const [modelExpanded, setModelExpanded] = useState(false);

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

      <div className="agent-profile">
        <div className="config-field">
          <label className="config-field__label">{l10n.t('About')}</label>
          <p className="agent-profile__about">{agent.about ?? l10n.t('No description available.')}</p>
        </div>
      </div>

      <div className="agent-model-collapsible">
        <button
          className="agent-model-collapsible__header"
          onClick={() => setModelExpanded((v) => !v)}
        >
          <span>{l10n.t('Model Configuration')}</span>
          <span className="agent-model-collapsible__meta">{l10n.t('optional')}</span>
          <span
            className={`codicon ${modelExpanded ? 'codicon-chevron-up' : 'codicon-chevron-down'} agent-model-collapsible__chevron`}
          />
        </button>
        {modelExpanded && (
          <div className="agent-model-collapsible__body">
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
                {l10n.t('Save Model')}
              </button>
            </div>
          </div>
        )}
      </div>

      <div className="config-field__actions" style={{ marginTop: 12 }}>
        <button className="config-btn config-btn--danger" onClick={handleRemoveMapping}>
          {l10n.t('Remove Mapping')}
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
              {l10n.t('Remove Mapping')}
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
            {l10n.t('Explore Tools')}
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
          {l10n.t('Add')}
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

function HistoryTab({ data }: { data: Record<string, unknown> }) {
  const history = (data.history as HistoryEntry[]) ?? [];

  if (history.length === 0) {
    return (
      <div className="config-tab-content">
        <div className="history-empty">
          <span className="codicon codicon-history history-empty__icon" />
          <p className="history-empty__text">{l10n.t('No activity yet.')}</p>
        </div>
      </div>
    );
  }

  return (
    <div className="config-tab-content">
      <div className="history-list">
        {history.map((entry, i) => (
          <div className="history-row" key={i}>
            <div className="history-timestamp">{new Date(entry.timestamp).toLocaleString()}</div>
            <div className="history-event">{entry.event}</div>
          </div>
        ))}
      </div>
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
                <span className="config-sidebar-tab__label">{l10n.t(tab.label)}</span>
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
          {activeTab === 'history' && <HistoryTab data={nodeData} />}
        </div>
      </div>
    </div>
  );
}
