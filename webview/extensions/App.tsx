/**
 * Extensions catalog webview UI — displays agents and tools from the
 * Asset Marketplace.
 *
 * Data is pushed from the extension host via `setAssets` messages after
 * fetching from `GET /marketplace/assets` on the Integration Hub.
 *
 * When step context is active (set by the journey editor via the extension
 * host), both agent and tool cards show a "Select" button that maps the
 * selected extension to the journey agent node.
 */
import { useEffect, useMemo, useState, type CSSProperties } from "react";
import * as l10n from "@vscode/l10n";
import { vscode } from "../shared/vscode";

interface StepContext {
  nodeId: string;
  label: string;
}

interface MarketplaceAgent {
  id: string;
  name: string;
  description: string;
  stages: string[];
}

interface MarketplaceTool {
  id: string;
  name: string;
  description: string;
}

interface Extension {
  id: string;
  name: string;
  description: string;
  icon: string;
  iconColor?: string;
  category: "agent" | "tool";
}

function getAgentIcon(agentId: string, agentName: string): string {
  if (agentId === "construct-builder-001" || agentName === "Construct Builder") {
    return "codicon-file-code";
  }
  if (agentId === "construct-deployer-001" || agentName === "Construct Deployer") {
    return "codicon-rocket";
  }
  if (agentId === "orchestrator-001" || agentId === "adaptive-agent-001" || agentName === "Adaptive Agent") {
    return "codicon-symbol-event";
  }
  return "codicon-hubot";
}

function getAgentIconColor(agentId: string, agentName: string): string | undefined {
  if (agentId === "orchestrator-001" || agentId === "adaptive-agent-001" || agentName === "Adaptive Agent") {
    return "#e8720c";
  }
  return undefined;
}

function toAgentExtension(agent: MarketplaceAgent): Extension {
  return {
    id: agent.id,
    name: agent.name,
    description: agent.description,
    icon: getAgentIcon(agent.id, agent.name),
    iconColor: getAgentIconColor(agent.id, agent.name),
    category: "agent",
  };
}

function toToolExtension(tool: MarketplaceTool): Extension {
  return {
    id: tool.id,
    name: tool.name,
    description: tool.description,
    icon: "codicon-tools",
    category: "tool",
  };
}

function ExtensionCard({
  ext,
  onSelect,
}: {
  ext: Extension;
  onSelect?: () => void;
}) {
  return (
    <div className="ext-card" style={styles.card}>
      <div style={styles.cardHeader}>
        <span className={`codicon ${ext.icon}`} style={{ ...styles.cardIcon, ...(ext.iconColor ? { color: ext.iconColor } : {}) }} />
        <div style={styles.cardInfo}>
          <div style={styles.cardName}>{ext.name}</div>
        </div>
        <span
          style={{
            ...styles.badge,
            ...(ext.category === "agent" ? styles.badgeAgent : styles.badgeTool),
          }}
        >
          {ext.category === "agent" ? "Agent" : "Tool"}
        </span>
      </div>
      <div style={styles.cardDescription}>{ext.description}</div>
      {onSelect && (
        <div style={styles.cardActions}>
          <button
            className="btn-select"
            style={styles.selectButton}
            onClick={onSelect}
          >
            <span
              className="codicon codicon-arrow-right"
              style={{ marginRight: 4, fontSize: 12 }}
            />
            Select
          </button>
        </div>
      )}
    </div>
  );
}

type LoadState = "idle" | "loading" | "loaded" | "error";

export function App() {
  const [extensions, setExtensions] = useState<Extension[]>([]);
  const [loadState, setLoadState] = useState<LoadState>("idle");
  const [errorMessage, setErrorMessage] = useState("");
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<"all" | "agent" | "tool">("all");
  const [stepContext, setStepContext] = useState<StepContext | null>(null);

  useEffect(() => {
    vscode.postMessage({ type: "ready" });
  }, []);

  useEffect(() => {
    const handler = (event: MessageEvent) => {
      const msg = event.data;
      if (msg?.type === "setStepContext") {
        setStepContext({ nodeId: msg.nodeId, label: msg.label });
      } else if (msg?.type === "clearStepContext") {
        setStepContext(null);
      } else if (msg?.type === "assetsLoading") {
        setLoadState("loading");
      } else if (msg?.type === "setAssets") {
        const agents: Extension[] = (msg.agents ?? []).map(toAgentExtension);
        const tools: Extension[] = (msg.tools ?? []).map(toToolExtension);
        setExtensions([...agents, ...tools]);
        setLoadState("loaded");
        setErrorMessage("");
      } else if (msg?.type === "assetsError") {
        setLoadState("error");
        setErrorMessage(msg.message ?? l10n.t('Failed to load assets.'));
      }
    };
    window.addEventListener("message", handler);
    return () => window.removeEventListener("message", handler);
  }, []);

  const filtered = useMemo(() => {
    let list = extensions;
    if (filter !== "all") {
      list = list.filter((e) => e.category === filter);
    }
    if (search.trim()) {
      const q = search.toLowerCase();
      list = list.filter(
        (e) =>
          e.name.toLowerCase().includes(q) ||
          e.description.toLowerCase().includes(q),
      );
    }
    return list;
  }, [extensions, search, filter]);

  const agents = filtered.filter((e) => e.category === "agent");
  const tools = filtered.filter((e) => e.category === "tool");

  const handleSelectAgent = (ext: Extension) => {
    vscode.postMessage({
      type: "selectAgentForStep",
      agentId: ext.id,
      agentName: ext.name,
    });
  };

  const handleSelectTool = (ext: Extension) => {
    vscode.postMessage({
      type: "selectToolForStep",
      toolId: ext.id,
      toolName: ext.name,
    });
  };

  const handleCancelStepContext = () => {
    vscode.postMessage({ type: "cancelStepContext" });
    setStepContext(null);
  };

  const handleRefresh = () => {
    vscode.postMessage({ type: "refresh" });
  };

  return (
    <div style={styles.page}>
      <style>{globalCSS}</style>
      <div style={styles.container}>
        <div style={styles.header}>
          <div style={styles.headerRow}>
            <div>
              <h2 style={styles.title}>{l10n.t('Extensions')}</h2>
              <p style={styles.subtitle}>{l10n.t('Agents and Tools for your workspace')}</p>
            </div>
            <button
              className="btn-refresh"
              style={styles.refreshButton}
              onClick={handleRefresh}
              title={l10n.t('Refresh')}
            >
              <span className="codicon codicon-refresh" />
            </button>
          </div>
        </div>

        {stepContext && (
          <div className="step-context-banner" style={styles.stepBanner}>
            <div style={styles.stepBannerContent}>
              <span
                className="codicon codicon-arrow-right"
                style={{ fontSize: 12, flexShrink: 0 }}
              />
              <span style={styles.stepBannerText}>
                Selecting for <strong>{stepContext.label}</strong>
              </span>
            </div>
            <button
              className="btn-cancel-context"
              style={styles.stepBannerClose}
              onClick={handleCancelStepContext}
              title={l10n.t('Cancel selection')}
            >
              <span className="codicon codicon-close" />
            </button>
          </div>
        )}

        <div style={styles.toolbar}>
          <div style={styles.searchWrapper}>
            <span
              className="codicon codicon-search"
              style={styles.searchIcon}
            />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={l10n.t('Search extensions…')}
              style={styles.searchInput}
            />
          </div>
          <div style={styles.filterGroup}>
            {(["all", "agent", "tool"] as const).map((f) => (
              <button
                key={f}
                className={`filter-btn ${filter === f ? "active" : ""}`}
                style={{
                  ...styles.filterButton,
                  ...(filter === f ? styles.filterActive : {}),
                }}
                onClick={() => setFilter(f)}
              >
                {f === "all" ? l10n.t('All') : f === "agent" ? l10n.t('Agents') : l10n.t('Tools')}
              </button>
            ))}
          </div>
        </div>

        {loadState === "loading" && (
          <div style={styles.emptyState}>
            <span
              className="codicon codicon-loading codicon-modifier-spin"
              style={{ fontSize: 24, marginBottom: 8, opacity: 0.4 }}
            />
            <span style={{ opacity: 0.5, fontSize: 12 }}>
              Loading marketplace assets…
            </span>
          </div>
        )}

        {loadState === "error" && (
          <div style={styles.emptyState}>
            <span
              className="codicon codicon-warning"
              style={{ fontSize: 24, marginBottom: 8, opacity: 0.4 }}
            />
            <span style={{ opacity: 0.5, fontSize: 12 }}>
              {errorMessage}
            </span>
            <button
              className="btn-retry"
              style={{ ...styles.refreshButton, marginTop: 8 }}
              onClick={handleRefresh}
            >
              Retry
            </button>
          </div>
        )}

        {loadState === "idle" && extensions.length === 0 && (
          <div style={styles.emptyState}>
            <span
              className="codicon codicon-extensions"
              style={{ fontSize: 32, marginBottom: 8, opacity: 0.25 }}
            />
            <span style={{ opacity: 0.5, fontSize: 12 }}>
              Waiting for project to load…
            </span>
          </div>
        )}

        {(loadState === "loaded" || extensions.length > 0) && (
          <>
            {agents.length > 0 && (
              <div style={styles.section}>
                <div style={styles.sectionHeader}>
                  <span
                    className="codicon codicon-hubot"
                    style={styles.sectionIcon}
                  />
                  <span style={styles.sectionLabel}>{l10n.t('Agents')}</span>
                  <span style={styles.sectionCount}>{agents.length}</span>
                </div>
                <div style={styles.grid}>
                  {agents.map((ext) => (
                    <ExtensionCard
                      key={ext.id}
                      ext={ext}
                      onSelect={
                        stepContext ? () => handleSelectAgent(ext) : undefined
                      }
                    />
                  ))}
                </div>
              </div>
            )}

            {tools.length > 0 && (
              <div style={styles.section}>
                <div style={styles.sectionHeader}>
                  <span
                    className="codicon codicon-tools"
                    style={styles.sectionIcon}
                  />
                  <span style={styles.sectionLabel}>{l10n.t('Tools')}</span>
                  <span style={styles.sectionCount}>{tools.length}</span>
                </div>
                <div style={styles.grid}>
                  {tools.map((ext) => (
                    <ExtensionCard
                      key={ext.id}
                      ext={ext}
                      onSelect={
                        stepContext ? () => handleSelectTool(ext) : undefined
                      }
                    />
                  ))}
                </div>
              </div>
            )}

            {filtered.length === 0 && (
              <div style={styles.emptyState}>
                <span
                  className="codicon codicon-extensions"
                  style={{ fontSize: 32, marginBottom: 8, opacity: 0.25 }}
                />
                <span style={{ opacity: 0.5, fontSize: 12 }}>
                  No extensions match your search.
                </span>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}

const styles: Record<string, CSSProperties> = {
  page: {
    display: "flex",
    flexDirection: "column",
    minHeight: "100vh",
    overflow: "auto",
    fontFamily: "var(--vscode-font-family)",
    fontSize: "var(--vscode-font-size)",
    color: "var(--vscode-foreground)",
    padding: "12px 10px",
  },
  container: {
    display: "flex",
    flexDirection: "column",
    width: "100%",
  },
  header: {
    marginBottom: 12,
  },
  headerRow: {
    display: "flex",
    alignItems: "flex-start",
    justifyContent: "space-between",
  },
  title: {
    margin: 0,
    fontSize: 14,
    fontWeight: 600,
  },
  subtitle: {
    margin: "2px 0 0",
    fontSize: 11,
    opacity: 0.6,
  },
  refreshButton: {
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    background: "transparent",
    border: "none",
    color: "var(--vscode-foreground)",
    cursor: "pointer",
    padding: 4,
    borderRadius: 4,
    opacity: 0.6,
    fontSize: 14,
    fontFamily: "var(--vscode-font-family)",
  },
  stepBanner: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    padding: "6px 10px",
    marginBottom: 10,
    borderRadius: 4,
    background: "var(--vscode-inputValidation-infoBackground, rgba(0, 127, 212, 0.15))",
    border: "1px solid var(--vscode-textLink-foreground)",
    fontSize: 12,
    gap: 6,
  },
  stepBannerContent: {
    display: "flex",
    alignItems: "center",
    gap: 6,
    flex: 1,
    minWidth: 0,
  },
  stepBannerText: {
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap" as const,
  },
  stepBannerClose: {
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    background: "transparent",
    border: "none",
    color: "var(--vscode-foreground)",
    cursor: "pointer",
    padding: 2,
    flexShrink: 0,
    opacity: 0.7,
  },
  toolbar: {
    display: "flex",
    flexDirection: "column" as const,
    gap: 8,
    marginBottom: 12,
  },
  searchWrapper: {
    display: "flex",
    alignItems: "center",
    width: "100%",
    background: "var(--vscode-input-background)",
    border: "1px solid var(--vscode-input-border, transparent)",
    borderRadius: 4,
    padding: "0 8px",
  },
  searchIcon: {
    fontSize: 14,
    opacity: 0.5,
    marginRight: 6,
  },
  searchInput: {
    flex: 1,
    background: "transparent",
    border: "none",
    outline: "none",
    color: "var(--vscode-input-foreground)",
    fontFamily: "var(--vscode-font-family)",
    fontSize: "var(--vscode-font-size)",
    padding: "6px 0",
  },
  filterGroup: {
    display: "flex",
    gap: 2,
    borderRadius: 4,
    overflow: "hidden",
    border: "1px solid var(--vscode-panel-border)",
  },
  filterButton: {
    padding: "4px 12px",
    background: "transparent",
    border: "none",
    color: "var(--vscode-foreground)",
    fontFamily: "var(--vscode-font-family)",
    fontSize: 11,
    cursor: "pointer",
    opacity: 0.6,
  },
  filterActive: {
    background: "var(--vscode-button-background)",
    color: "var(--vscode-button-foreground)",
    opacity: 1,
  },
  section: {
    marginBottom: 16,
  },
  sectionHeader: {
    display: "flex",
    alignItems: "center",
    gap: 6,
    marginBottom: 12,
  },
  sectionIcon: {
    fontSize: 14,
    opacity: 0.6,
  },
  sectionLabel: {
    fontSize: 12,
    fontWeight: 600,
    textTransform: "uppercase" as const,
    letterSpacing: "0.05em",
    opacity: 0.7,
  },
  sectionCount: {
    fontSize: 10,
    opacity: 0.4,
    padding: "1px 6px",
    borderRadius: 8,
    background: "var(--vscode-badge-background)",
    color: "var(--vscode-badge-foreground)",
  },
  grid: {
    display: "flex",
    flexDirection: "column" as const,
    gap: 8,
  },
  card: {
    display: "flex",
    flexDirection: "column",
    padding: "10px 12px",
    borderRadius: 4,
    border: "1px solid var(--vscode-panel-border)",
    background: "var(--vscode-editorWidget-background)",
    gap: 6,
  },
  cardHeader: {
    display: "flex",
    alignItems: "center",
    gap: 10,
  },
  cardIcon: {
    fontSize: 22,
    flexShrink: 0,
    opacity: 0.8,
  },
  cardInfo: {
    flex: 1,
    minWidth: 0,
  },
  cardName: {
    fontWeight: 600,
    fontSize: 13,
    lineHeight: 1.3,
  },
  badge: {
    fontSize: 10,
    fontWeight: 600,
    padding: "2px 8px",
    borderRadius: 10,
    textTransform: "uppercase" as const,
    letterSpacing: "0.04em",
    flexShrink: 0,
  },
  badgeAgent: {
    background: "var(--vscode-textLink-foreground)",
    color: "var(--vscode-editor-background)",
  },
  badgeTool: {
    background: "var(--vscode-charts-green, #4caf50)",
    color: "var(--vscode-editor-background)",
  },
  cardDescription: {
    fontSize: 12,
    lineHeight: 1.5,
    opacity: 0.7,
  },
  cardActions: {
    display: "flex",
    gap: 6,
    alignItems: "center",
  },
  selectButton: {
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    padding: "5px 12px",
    background: "var(--vscode-textLink-foreground)",
    color: "var(--vscode-editor-background)",
    border: "none",
    borderRadius: 4,
    cursor: "pointer",
    fontSize: 12,
    fontWeight: 600,
    fontFamily: "var(--vscode-font-family)",
  },
  emptyState: {
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    justifyContent: "center",
    padding: "48px 0",
    gap: 4,
  },
};

const globalCSS = `
  * { box-sizing: border-box; }

  input::placeholder { color: var(--vscode-input-placeholderForeground); }

  .searchWrapper:focus-within {
    border-color: var(--vscode-focusBorder) !important;
  }

  .ext-card {
    transition: border-color 0.15s;
  }
  .ext-card:hover {
    border-color: var(--vscode-focusBorder) !important;
  }

  .filter-btn:hover:not(.active) {
    background: var(--vscode-toolbar-hoverBackground, rgba(90, 93, 94, 0.31));
    opacity: 0.8;
  }

  .btn-select:hover {
    opacity: 0.9;
  }

  .btn-cancel-context:hover {
    opacity: 1 !important;
  }

  .btn-refresh:hover {
    opacity: 1 !important;
    background: var(--vscode-toolbar-hoverBackground, rgba(90, 93, 94, 0.31)) !important;
  }

  .btn-retry:hover {
    opacity: 1 !important;
    background: var(--vscode-toolbar-hoverBackground, rgba(90, 93, 94, 0.31)) !important;
  }

  .step-context-banner {
    transition: opacity 0.15s;
  }

  @keyframes codicon-spin {
    100% { transform: rotate(360deg); }
  }
  .codicon-modifier-spin {
    animation: codicon-spin 1.5s steps(30) infinite;
  }
`;
