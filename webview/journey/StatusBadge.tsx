interface StatusBadgeProps {
  /** Node execution status key (e.g. "pending", "completed", "in_progress"). */
  status?: string;
}

/** Maps status keys to their codicon, CSS class, and accessible tooltip label. */
const STATUS_CONFIG: Record<string, { icon: string; className: string; label: string }> = {
  approved: { icon: "codicon-verified", className: "status-badge--approved", label: "Approved" },
  pending: { icon: "codicon-info", className: "status-badge--pending", label: "Pending" },
  ready: { icon: "codicon-play", className: "status-badge--ready", label: "Ready for Execution" },
  in_progress: { icon: "codicon-sync", className: "status-badge--progress", label: "Execution In Progress" },
  completed: { icon: "codicon-check", className: "status-badge--completed", label: "Execution Completed" },
  agent_missing: { icon: "codicon-warning", className: "status-badge--error", label: "Agent Missing" },
  tool_missing: { icon: "codicon-warning", className: "status-badge--error", label: "Tool Missing" },
  under_review: { icon: "codicon-eye", className: "status-badge--review", label: "Under Review" },
  failed: { icon: "codicon-error", className: "status-badge--error", label: "Execution Failed" },
};

/** Renders a small coloured badge with a codicon, or nothing when status is absent. */
export function StatusBadge({ status }: StatusBadgeProps) {
  if (!status) return null;

  const config = STATUS_CONFIG[status];
  if (!config) return null;

  return (
    <div className={`journey-status-badge ${config.className}`} title={config.label}>
      <span className={`codicon ${config.icon}`} />
    </div>
  );
}
