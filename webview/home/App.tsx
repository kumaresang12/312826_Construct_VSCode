/**
 * Home webview UI — project creation form and recent projects list.
 * @module webview/home/App
 */

import { useEffect, useState, type CSSProperties } from 'react';
import * as l10n from '@vscode/l10n';
import { vscode } from '../shared/vscode';

interface RecentProject {
  name: string;
  folderUri: string;
  backendUrl: string;
  lastOpened: string;
}

/**
 * Formats an ISO timestamp as a human-readable relative time string.
 *
 * @param iso - ISO 8601 date string
 * @returns Relative time (e.g. "just now", "5m ago", "2d ago") or locale date if older
 */
function formatTimeAgo(iso: string): string {
  const seconds = Math.floor((Date.now() - new Date(iso).getTime()) / 1000);
  if (seconds < 60) return l10n.t('just now');
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return l10n.t('{0}m ago', minutes);
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return l10n.t('{0}h ago', hours);
  const days = Math.floor(hours / 24);
  if (days < 30) return l10n.t('{0}d ago', days);
  return new Date(iso).toLocaleDateString();
}

/**
 * Extracts the last path segment from a folder URI for display.
 *
 * @param uri - File URI (e.g. file:///path/to/project)
 * @returns Last path segment, or the original URI if parsing fails
 */
function folderName(uri: string): string {
  try {
    const path = decodeURIComponent(new URL(uri).pathname);
    return path.replace(/\/$/, '').split('/').pop() ?? uri;
  } catch {
    return uri;
  }
}

/** Form for creating a new Construct project (name only). */
function NewProjectForm({ onCancel }: { onCancel: () => void }) {
  const [name, setName] = useState('');

  const handleCreate = () => {
    if (!name.trim()) return;
    vscode.postMessage({ type: 'createProject', name });
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      handleCreate();
    } else if (e.key === 'Escape') {
      onCancel();
    }
  };

  return (
    <div style={styles.formCard}>
      <label style={styles.label}>{l10n.t('Project Name')}</label>
      <input
        type="text"
        value={name}
        onChange={(e) => setName(e.target.value)}
        onKeyDown={handleKeyDown}
        placeholder={l10n.t('My Project')}
        autoFocus
        style={styles.input}
      />
      <div style={styles.formActions}>
        <button onClick={handleCreate} style={styles.primaryButton}>
          {l10n.t('Create')}
        </button>
        <button onClick={onCancel} style={styles.secondaryButton}>
          {l10n.t('Cancel')}
        </button>
      </div>
    </div>
  );
}

/** Single row in the recent projects list with open/remove actions. */
function ProjectRow({
  project,
  onOpen,
  onRemove,
}: {
  project: RecentProject;
  onOpen: () => void;
  onRemove: () => void;
}) {
  return (
    <div className="project-row" style={styles.projectRow} onClick={onOpen}>
      <span className="codicon codicon-folder" style={styles.projectIcon} />
      <div style={styles.projectInfo}>
        <div style={styles.projectName}>{project.name}</div>
        <div style={styles.projectPath}>{folderName(project.folderUri)}</div>
      </div>
      <span style={styles.projectTime}>{formatTimeAgo(project.lastOpened)}</span>
      <button
        className="remove-btn"
        onClick={(e) => {
          e.stopPropagation();
          onRemove();
        }}
        style={styles.removeButton}
        title={l10n.t('Remove from recents')}
      >
        <span className="codicon codicon-close" />
      </button>
    </div>
  );
}

/** Home panel root component — project creation form and recent projects list. */
export function App() {
  const [showForm, setShowForm] = useState(false);
  const [recentProjects, setRecentProjects] = useState<RecentProject[]>([]);

  useEffect(() => {
    const handler = (event: MessageEvent) => {
      const msg = event.data;
      if (msg.type === 'init') {
        setRecentProjects(msg.recentProjects ?? []);
      }
    };
    window.addEventListener('message', handler);
    vscode.postMessage({ type: 'ready' });
    return () => window.removeEventListener('message', handler);
  }, []);

  const handleOpen = (folderUri: string) => {
    vscode.postMessage({ type: 'openProject', folderUri });
  };

  const handleRemove = (folderUri: string) => {
    vscode.postMessage({ type: 'removeProject', folderUri });
  };

  return (
    <div style={styles.page}>
      <style>{globalCSS}</style>
      <div style={styles.container}>
        <div style={styles.header}>
          <h2 style={styles.title}>{l10n.t('Construct')}</h2>
          <p style={styles.subtitle}>{l10n.t('AI orchestration workspace')}</p>
        </div>

        <div style={styles.section}>
          {showForm ? (
            <NewProjectForm onCancel={() => setShowForm(false)} />
          ) : (
            <button onClick={() => setShowForm(true)} style={styles.newProjectButton}>
              <span className="codicon codicon-add" style={{ marginRight: 6 }} />
              {l10n.t('New Project')}
            </button>
          )}
        </div>

        {recentProjects.length > 0 && (
          <div style={styles.section}>
            <div style={styles.sectionLabel}>{l10n.t('Recent Projects')}</div>
            <div style={styles.projectList}>
              {recentProjects.map((project) => (
                <ProjectRow
                  key={project.folderUri}
                  project={project}
                  onOpen={() => handleOpen(project.folderUri)}
                  onRemove={() => handleRemove(project.folderUri)}
                />
              ))}
            </div>
          </div>
        )}

        {recentProjects.length === 0 && !showForm && (
          <div style={styles.emptyState}>
            <span
              className="codicon codicon-project"
              style={{ fontSize: 28, marginBottom: 8, opacity: 0.25 }}
            />
            <span style={{ opacity: 0.5, fontSize: 12 }}>
              {l10n.t('No recent projects. Create one to get started.')}
            </span>
          </div>
        )}
      </div>
    </div>
  );
}

const styles: Record<string, CSSProperties> = {
  page: {
    display: 'flex',
    justifyContent: 'center',
    alignItems: 'center',
    height: '100vh',
    overflow: 'auto',
    fontFamily: 'var(--vscode-font-family)',
    fontSize: 'var(--vscode-font-size)',
    color: 'var(--vscode-foreground)',
  },
  container: {
    display: 'flex',
    flexDirection: 'column',
    width: '100%',
    maxWidth: 420,
    padding: '24px',
  },
  header: {
    marginBottom: 24,
  },
  title: {
    margin: 0,
    fontSize: 18,
    fontWeight: 600,
  },
  subtitle: {
    margin: '4px 0 0',
    fontSize: 12,
    opacity: 0.6,
  },
  section: {
    marginBottom: 20,
  },
  sectionLabel: {
    fontSize: 11,
    fontWeight: 600,
    textTransform: 'uppercase' as const,
    letterSpacing: '0.05em',
    opacity: 0.6,
    marginBottom: 8,
  },
  newProjectButton: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    width: '100%',
    padding: '8px 14px',
    background: 'var(--vscode-button-background)',
    color: 'var(--vscode-button-foreground)',
    border: 'none',
    borderRadius: 4,
    cursor: 'pointer',
    fontSize: 13,
    fontFamily: 'var(--vscode-font-family)',
  },
  formCard: {
    padding: '12px',
    border: '1px solid var(--vscode-panel-border)',
    borderRadius: 6,
    background: 'var(--vscode-sideBar-background)',
  },
  label: {
    display: 'block',
    fontSize: 12,
    marginBottom: 4,
    opacity: 0.8,
  },
  input: {
    width: '100%',
    boxSizing: 'border-box' as const,
    marginBottom: 10,
    padding: '6px 8px',
    background: 'var(--vscode-input-background)',
    color: 'var(--vscode-input-foreground)',
    border: '1px solid var(--vscode-input-border, transparent)',
    borderRadius: 3,
    fontFamily: 'var(--vscode-font-family)',
    fontSize: 'var(--vscode-font-size)',
    outline: 'none',
  },
  formActions: {
    display: 'flex',
    gap: 8,
    marginTop: 2,
  },
  primaryButton: {
    padding: '6px 14px',
    background: 'var(--vscode-button-background)',
    color: 'var(--vscode-button-foreground)',
    border: 'none',
    borderRadius: 3,
    cursor: 'pointer',
    fontSize: 12,
    fontFamily: 'var(--vscode-font-family)',
  },
  secondaryButton: {
    padding: '6px 14px',
    background: 'transparent',
    color: 'var(--vscode-foreground)',
    border: '1px solid var(--vscode-panel-border)',
    borderRadius: 3,
    cursor: 'pointer',
    fontSize: 12,
    fontFamily: 'var(--vscode-font-family)',
  },
  projectList: {
    display: 'flex',
    flexDirection: 'column',
    gap: 2,
  },
  projectRow: {
    display: 'flex',
    alignItems: 'center',
    padding: '8px 10px',
    borderRadius: 6,
    cursor: 'pointer',
    gap: 10,
  },
  projectIcon: {
    fontSize: 16,
    opacity: 0.5,
    flexShrink: 0,
  },
  projectInfo: {
    flex: 1,
    minWidth: 0,
  },
  projectName: {
    fontWeight: 500,
    fontSize: 13,
    whiteSpace: 'nowrap' as const,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
  },
  projectPath: {
    fontSize: 11,
    opacity: 0.5,
    whiteSpace: 'nowrap' as const,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
  },
  projectTime: {
    fontSize: 11,
    opacity: 0.4,
    flexShrink: 0,
    whiteSpace: 'nowrap' as const,
  },
  removeButton: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    width: 22,
    height: 22,
    flexShrink: 0,
    background: 'transparent',
    color: 'var(--vscode-foreground)',
    border: 'none',
    borderRadius: 4,
    cursor: 'pointer',
    opacity: 0,
    fontSize: 12,
  },
  emptyState: {
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    justifyContent: 'center',
    padding: '32px 0',
    gap: 4,
  },
};

const globalCSS = `
  * { box-sizing: border-box; }

  .project-row:hover {
    background: var(--vscode-list-hoverBackground);
  }

  .project-row:hover .remove-btn {
    opacity: 0.6;
  }

  .remove-btn:hover {
    opacity: 1 !important;
    background: var(--vscode-toolbar-hoverBackground);
  }

  button:hover {
    opacity: 0.9;
  }

  input:focus {
    border-color: var(--vscode-focusBorder) !important;
  }
`;
