import { useState, type CSSProperties } from "react";
import * as l10n from "@vscode/l10n";
import { vscode } from "../shared/vscode";

interface AddNodeDrawerProps {
  sourceNodeId: string;
  onClose: () => void;
}

/**
 * Slide-out drawer for adding a new node to the journey graph.
 * Collects node type, label, optional description, and step-specific fields,
 * then posts an `addNodeRequest` message to the extension host.
 *
 * @param sourceNodeId - ID of the node from which the new node will connect
 * @param onClose - Callback when the drawer is dismissed
 */
/** The add button only exists on Step nodes, so the node type is always journeyStep. */
const NODE_TYPE = "journeyStep";

export function AddNodeDrawer({ sourceNodeId, onClose }: AddNodeDrawerProps) {
  const [label, setLabel] = useState("");
  const [description, setDescription] = useState("");

  const handleSubmit = () => {
    const trimmed = label.trim();
    if (!trimmed) return;
    vscode.postMessage({
      type: "addNodeRequest",
      sourceNodeId,
      nodeType: NODE_TYPE,
      label: trimmed,
      description: description.trim() || undefined,
    });
    onClose();
  };

  return (
    <>
      <div style={s.overlay} onClick={onClose} />
      <div style={s.drawer}>
        <div style={s.header}>
          <span className="codicon codicon-add" style={{ fontSize: 14 }} />
          <span style={s.headerTitle}>{l10n.t('Add Step')}</span>
          <button type="button" style={s.closeBtn} onClick={onClose} title={l10n.t('Close')}>
            <span className="codicon codicon-close" />
          </button>
        </div>

        <div style={s.body}>
          <div style={s.field}>
            <label style={s.label}>{l10n.t('Label')}</label>
            <input
              style={s.input}
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              placeholder={l10n.t('Node label…')}
              autoFocus
              onKeyDown={(e) => {
                if (e.key === "Enter") handleSubmit();
                if (e.key === "Escape") onClose();
              }}
            />
          </div>

          <div style={s.field}>
            <label style={s.label}>{l10n.t('Description (optional)')}</label>
            <textarea
              style={s.textarea}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder={l10n.t('Brief description…')}
              rows={2}
              onKeyDown={(e) => {
                if (e.key === "Escape") onClose();
              }}
            />
          </div>

          <div style={s.meta}>
            <span className="codicon codicon-arrow-right" style={{ fontSize: 10, opacity: 0.5 }} />
            <span>from {sourceNodeId}</span>
          </div>
        </div>

        <div style={s.footer}>
          <button type="button" style={s.cancelBtn} onClick={onClose}>{l10n.t('Cancel')}</button>
          <button
            type="button"
            style={{ ...s.addBtn, opacity: label.trim() ? 1 : 0.4 }}
            disabled={!label.trim()}
            onClick={handleSubmit}
          >
            {l10n.t('Add Step')}
          </button>
        </div>
      </div>
    </>
  );
}

const s: Record<string, CSSProperties> = {
  overlay: {
    position: "absolute",
    inset: 0,
    background: "rgba(0,0,0,0.3)",
    zIndex: 100,
  },
  drawer: {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    width: 280,
    zIndex: 101,
    display: "flex",
    flexDirection: "column",
    background: "var(--vscode-sideBar-background)",
    borderLeft: "1px solid var(--vscode-panel-border)",
    fontFamily: "var(--vscode-font-family)",
    fontSize: "var(--vscode-font-size)",
    color: "var(--vscode-foreground)",
  },
  header: {
    display: "flex",
    alignItems: "center",
    gap: 6,
    padding: "10px 12px",
    borderBottom: "1px solid var(--vscode-panel-border)",
  },
  headerTitle: {
    fontWeight: 600,
    fontSize: 13,
    flex: 1,
  },
  closeBtn: {
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    width: 22,
    height: 22,
    background: "none",
    border: "none",
    color: "var(--vscode-foreground)",
    cursor: "pointer",
    borderRadius: 4,
    opacity: 0.6,
  },
  body: {
    flex: 1,
    overflowY: "auto",
    padding: "12px",
    display: "flex",
    flexDirection: "column",
    gap: 14,
  },
  field: {
    display: "flex",
    flexDirection: "column",
    gap: 4,
  },
  label: {
    fontSize: 11,
    fontWeight: 600,
    textTransform: "uppercase" as const,
    letterSpacing: "0.05em",
    opacity: 0.6,
  },
  input: {
    padding: "5px 8px",
    borderRadius: 4,
    border: "1px solid var(--vscode-panel-border)",
    background: "var(--vscode-input-background)",
    color: "var(--vscode-input-foreground)",
    fontFamily: "var(--vscode-font-family)",
    fontSize: "var(--vscode-font-size)",
    outline: "none",
  },
  textarea: {
    padding: "5px 8px",
    borderRadius: 4,
    border: "1px solid var(--vscode-panel-border)",
    background: "var(--vscode-input-background)",
    color: "var(--vscode-input-foreground)",
    fontFamily: "var(--vscode-font-family)",
    fontSize: "var(--vscode-font-size)",
    outline: "none",
    resize: "vertical" as const,
    minHeight: 40,
  },
  meta: {
    display: "flex",
    alignItems: "center",
    gap: 4,
    fontSize: 11,
    opacity: 0.5,
  },
  footer: {
    display: "flex",
    justifyContent: "flex-end",
    gap: 8,
    padding: "10px 12px",
    borderTop: "1px solid var(--vscode-panel-border)",
  },
  cancelBtn: {
    padding: "5px 12px",
    borderRadius: 4,
    border: "1px solid var(--vscode-panel-border)",
    background: "var(--vscode-button-secondaryBackground)",
    color: "var(--vscode-button-secondaryForeground)",
    cursor: "pointer",
    fontSize: "var(--vscode-font-size)",
    fontFamily: "var(--vscode-font-family)",
  },
  addBtn: {
    padding: "5px 12px",
    borderRadius: 4,
    border: "none",
    background: "var(--vscode-button-background)",
    color: "var(--vscode-button-foreground)",
    cursor: "pointer",
    fontSize: "var(--vscode-font-size)",
    fontFamily: "var(--vscode-font-family)",
    fontWeight: 600,
  },
};
