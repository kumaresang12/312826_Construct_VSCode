/**
 * Chat webview UI application.
 * Renders streamed assistant output, tool activity, elicitation forms, and prompt composer.
 *
 * @module webview/chat/App
 */

import { marked } from 'marked';
import {
  Component,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import { vscode } from '../shared/vscode';
import * as l10n from '@vscode/l10n';

// ── Error Boundary ─────────────────────────────────────────────────────────────
// Catches render errors in the message list so a single bad entry can't blank
// the entire chat panel.
class MessageListErrorBoundary extends Component<
  { children: ReactNode },
  { hasError: boolean; message: string }
> {
  constructor(props: { children: ReactNode }) {
    super(props);
    this.state = { hasError: false, message: '' };
  }
  static getDerivedStateFromError(error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    return { hasError: true, message };
  }
  override render() {
    if (this.state.hasError) {
      return (
        <div style={{ padding: '16px', opacity: 0.7, fontSize: 12 }}>
          <span className="codicon codicon-warning" style={{ marginRight: 6 }} />
          Chat render error — scroll up to see previous messages.
          <div style={{ marginTop: 4, opacity: 0.5, fontFamily: 'monospace' }}>
            {this.state.message}
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
// ──────────────────────────────────────────────────────────────────────────────
import type {
  ChatEntry,
  ChatEntryWithoutId,
  ElicitationFieldValue,
  ElicitationSchema,
  FieldSchema,
  IncomingMessage,
  JourneyActionBase,
  JourneyActionCardProps,
  JourneyActionMsg,
  PersistedState,
  SelectOption,
  SessionTab,
  ToolEntry,
} from './types';
import { isRecord, summarizeToolInput } from './utils';

type ResumeTurnMessage = Extract<IncomingMessage, { type: 'resumeTurn' }>;

/** Maximum height (px) for the prompt textarea before scrolling. */
const MAX_TEXTAREA_HEIGHT = 200;

/**
 * How long the user must be inactive before the session-expiry warning modal appears.
 * Set to match your Keycloak realm's SSO Session Idle minus 5 minutes (default assumes 30 min).
 * Temporarily lower this (e.g. 15_000) to test without waiting.
 */
const IDLE_WARNING_MS = 25 * 60 * 1000;

/** Seconds shown in the countdown before auto sign-out when the user ignores the modal. */
const IDLE_COUNTDOWN_SECONDS = 60;

// --- Markdown setup ---

marked.setOptions({ breaks: true, gfm: true });

/** Converts markdown into HTML for rendering in assistant message bubbles. */
function renderMarkdown(source: string): string {
  return marked.parse(source) as string;
}

/**
 * Improves readability for journey-plan prose streamed by backend by:
 * - preserving markdown list markers so wrapped text stays properly aligned
 * - moving step description text to a continuation line under the same list item
 */
function prettifyJourneyPlanText(source: string): string {
  if (!/Phase\s+\d+:/i.test(source) || !/-\s*Step\s+/i.test(source)) {
    return source;
  }

  const lines = source.split('\n');
  const out: string[] = [];
  let activeStepDescIndex: number | null = null;

  const isStepBoundaryLine = (line: string): boolean => {
    const trimmed = line.trim();
    if (!trimmed) {
      return true;
    }
    if (/^[-*+]\s+/.test(trimmed)) {
      return true;
    }
    if (/^\d+[.)]\s+/.test(trimmed)) {
      return true;
    }
    if (/^(Phase|SubPhase)\s+\d+/i.test(trimmed)) {
      return true;
    }
    if (/^#+\s+/.test(trimmed)) {
      return true;
    }
    return false;
  };

  for (const line of lines) {
    if (activeStepDescIndex !== null && !isStepBoundaryLine(line)) {
      const continuation = line.trim();
      if (continuation) {
        out[activeStepDescIndex] = `${out[activeStepDescIndex]} ${continuation}`;
      }
      continue;
    }
    activeStepDescIndex = null;

    // Match bolded step line: - **Step N: Title** — Description
    const boldWithDesc = line.match(/^([ \t]*)-\s*\*\*(Step\s*[^:]*:\s*.+?)\*\*\s*—\s*(.+)$/i);
    if (boldWithDesc) {
      // Normalize list depth so malformed upstream spacing does not create nested lists.
      const indent = '';
      const stepTitle = boldWithDesc[2]?.trim() ?? '';
      const stepDescription = boldWithDesc[3]?.trim() ?? '';
      out.push(`${indent}- **${stepTitle}**`);
      if (stepDescription) {
        out.push(`${indent}  ${stepDescription}`);
        activeStepDescIndex = out.length - 1;
      }
      continue;
    }

    // Match plain step line: - Step N: Title — Description
    const plainWithDesc = line.match(/^([ \t]*)-\s*(Step\s*[^:]*:\s*.+?)\s*—\s*(.+)$/i);
    if (plainWithDesc) {
      const indent = '';
      const stepTitle = plainWithDesc[2]?.trim() ?? '';
      const stepDescription = plainWithDesc[3]?.trim() ?? '';
      out.push(`${indent}- ${stepTitle}`);
      if (stepDescription) {
        out.push(`${indent}  ${stepDescription}`);
        activeStepDescIndex = out.length - 1;
      }
      continue;
    }

    // Match step-only lines (bold/plain) so at least bullet marker is normalized.
    const boldStepOnly = line.match(/^([ \t]*)-\s*\*\*(Step\s*[^:]*:\s*.+?)\*\*$/i);
    if (boldStepOnly) {
      const indent = '';
      const stepTitle = boldStepOnly[2]?.trim() ?? '';
      out.push(`${indent}- **${stepTitle}**`);
      continue;
    }

    const plainStepOnly = line.match(/^([ \t]*)-\s*(Step\s*[^:]*:\s*.+)$/i);
    if (plainStepOnly) {
      const indent = '';
      const stepTitle = plainStepOnly[2]?.trim() ?? '';
      out.push(`${indent}- ${stepTitle}`);
      continue;
    }

    out.push(line);
  }

  return out.join('\n');
}

interface TrustedTypesPolicy {
  createHTML: (s: string) => TrustedHTML;
}

interface TrustedTypesHost {
  trustedTypes?: {
    createPolicy: (
      name: string,
      config: { createHTML: (s: string) => string }
    ) => TrustedTypesPolicy;
  };
}

let markdownPolicy: TrustedTypesPolicy | null = null;

/**
 * Wraps raw HTML in a Trusted Types policy when the browser enforces it
 * (e.g. Cursor webview CSP). Falls back to plain string in environments
 * without Trusted Types support.
 */
function asTrustedHtml(html: string): string | TrustedHTML {
  if (typeof window === 'undefined') {
    return html;
  }
  const tt = (window as unknown as TrustedTypesHost).trustedTypes;
  if (!tt) {
    return html;
  }
  if (!markdownPolicy) {
    try {
      markdownPolicy = tt.createPolicy('construct-markdown', {
        createHTML: (s) => s,
      });
    } catch {
      return html;
    }
  }
  return markdownPolicy.createHTML(html);
}

// --- Components ---

/** Renders a user-authored message bubble with role label. */
function UserMessage({
  content,
  attachmentFilename,
}: {
  content: string;
  attachmentFilename?: string;
}) {
  return (
    <div style={styles.userBubble}>
      <div style={styles.roleLabel}>{l10n.t('You')}</div>
      <div style={styles.userBubbleInner}>
        {attachmentFilename && (
          <div style={styles.userAttachmentBadge}>
            <span
              className="codicon codicon-file"
              style={{ fontSize: 10, marginRight: 4, flexShrink: 0 }}
            />
            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {attachmentFilename}
            </span>
          </div>
        )}
        <div style={styles.userContent}>{content}</div>
      </div>
    </div>
  );
}

/** Renders an assistant response bubble with markdown-rendered content. */
function AssistantMessage({ content }: { content: string }) {
  const formattedContent = prettifyJourneyPlanText(content);
  return (
    <div style={styles.assistantBubble}>
      <div style={styles.roleLabel}>{l10n.t('Assistant')}</div>
      <div
        className="markdown-body"
        style={styles.markdown}
        dangerouslySetInnerHTML={{ __html: asTrustedHtml(renderMarkdown(formattedContent)) }}
      />
    </div>
  );
}

/**
 * Formats a millisecond duration with precision:
 * under 1s → "XXXms", under 10s → "1.23s", 10s+ → "12s".
 */
function formatDuration(ms: number): string {
  if (ms < 1000) {
    return `${Math.round(ms)}ms`;
  }
  const s = ms / 1000;
  return s < 10 ? `${s.toFixed(2)}s` : `${Math.round(s)}s`;
}

/** Strips MCP server prefix and converts snake_case tool names to Title Case. */
function formatToolName(name: string): string {
  const raw = name.startsWith('mcp__') ? name.split('__').slice(2).join('__') : name;
  return raw
    .split('_')
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ');
}

/**
 * Patches the oldest tool entry matching the given name and status.
 * FIFO ordering ensures correct matching when the same tool runs in parallel.
 *
 * @returns A new entries array with the patch applied, or the original if no match.
 */
function patchOldestToolEntry(
  entries: ChatEntry[],
  toolName: string,
  fromStatus: ToolEntry['status'],
  patch: Partial<ToolEntry>
): ChatEntry[] {
  const idx = entries.findIndex(
    (entry) => entry.type === 'tool' && entry.name === toolName && entry.status === fromStatus
  );
  if (idx === -1) {
    return entries;
  }

  const updated = [...entries];
  const current = updated[idx];
  if (current.type !== 'tool') {
    return entries;
  }

  updated[idx] = {
    ...current,
    ...patch,
  };
  return updated;
}

function applyResumedTurnEntries(
  entries: ChatEntry[],
  snapshot: ResumeTurnMessage['snapshot'],
  nextEntryId: () => string
) {
  const lastUserIdx = entries.reduceRight((found, entry, idx) => {
    if (found !== -1) {
      return found;
    }
    return entry.type === 'user' ? idx : -1;
  }, -1);

  const retained = lastUserIdx === -1 ? entries : entries.slice(0, lastUserIdx + 1);
  const resumed: ChatEntryWithoutId[] = [];

  if (snapshot.thinkingText.trim().length > 0) {
    resumed.push({
      type: 'thinking',
      content: snapshot.thinkingText,
      status: 'streaming',
      startedAt: snapshot.startedAt,
    });
  }

  for (const tool of snapshot.tools) {
    resumed.push({
      type: 'tool',
      name: tool.name,
      status: tool.status,
      ...(tool.input ? { input: tool.input } : {}),
      ...(tool.result !== undefined ? { result: tool.result } : {}),
      ...(tool.progress !== undefined ? { progress: tool.progress } : {}),
      ...(tool.total !== undefined ? { total: tool.total } : {}),
      ...(tool.startedAt !== undefined ? { startedAt: tool.startedAt } : {}),
      ...(tool.endedAt !== undefined ? { endedAt: tool.endedAt } : {}),
    });
  }

  if (snapshot.assistantText.length > 0) {
    resumed.push({
      type: 'assistant',
      content: snapshot.assistantText,
    });
  }

  return [...retained, ...resumed.map((entry) => ({ ...entry, id: nextEntryId() }))];
}

/**
 * Strips ALL top-level JSON blocks (both `{...}` and `[...]`) from a text
 * string, keeping only the surrounding prose.
 * Handles nested structures and quoted strings with escape sequences.
 * Used to remove steps-plan arrays, form JSON, and any other raw JSON that the
 * backend embeds in the text stream alongside a dedicated SSE event.
 */
function stripJsonBlocks(text: string): string {
  const parts: string[] = [];
  let i = 0;
  let segStart = 0;
  while (i < text.length) {
    const ch = text[i];
    if (ch === '{' || ch === '[') {
      // Flush prose before this block
      parts.push(text.slice(segStart, i));
      // Walk over the entire JSON block with a bracket stack
      const stack: string[] = [ch];
      let j = i + 1;
      let inStr = false;
      let esc = false;
      while (j < text.length && stack.length > 0) {
        const c = text[j];
        if (esc) {
          esc = false;
          j++;
          continue;
        }
        if (c === '\\' && inStr) {
          esc = true;
          j++;
          continue;
        }
        if (c === '"') {
          inStr = !inStr;
          j++;
          continue;
        }
        if (!inStr) {
          if (c === '{' || c === '[') {
            stack.push(c);
          } else if (c === '}' || c === ']') {
            stack.pop();
          }
        }
        j++;
      }
      i = j;
      segStart = i;
    } else {
      i++;
    }
  }
  parts.push(text.slice(segStart));
  // Collapse triple+ newlines left behind by removed blocks and trim
  return parts
    .join('')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Removes machine payload artifacts that are appended after readable prose.
 * Keeps normal markdown/code examples unless they match known internal signatures.
 */
function stripTrailingMachinePayload(text: string): string {
  let out = text;

  // Backend may append payload inside trailing HTML comments.
  out = out.replace(/\s*<!--[\s\S]*?-->\s*$/g, '');

  // If machine payload signatures appear, cut everything from first signature onward.
  // This handles both complete and partial streamed JSON payloads.
  const signatures = [
    /\[\s*\{\s*"Step (?:No\.|N)"\s*:/g,
    /"workflow_id"\s*:\s*"/g,
    /"execution_payload"\s*:/g,
    /"indicative_journey"\s*:/g,
    /"__raw_dict_str"\s*:/g,
  ];

  let cutAt = -1;
  for (const re of signatures) {
    const m = re.exec(out);
    if (m && (cutAt === -1 || m.index < cutAt)) {
      cutAt = m.index;
    }
  }

  if (cutAt !== -1) {
    // Keep all human-readable prose before the leaked machine payload starts.
    out = out.slice(0, cutAt);
  }

  // Remove trailing incomplete markdown/json fragments left after truncation,
  // e.g. "```json\n[\n{" which renders as an empty gray code block.
  const fenceCount = (out.match(/```/g) ?? []).length;
  if (fenceCount % 2 === 1) {
    const lastFence = out.lastIndexOf('```');
    if (lastFence !== -1) {
      out = out.slice(0, lastFence);
    }
  }

  // Drop dangling trailing opener-only lines from leaked payload fragments.
  out = out.replace(/(?:\n[ \t]*[\[\{][ \t]*)+$/g, '');
  out = out.replace(/\n[ \t]*```(?:json)?[ \t]*$/g, '');

  return out.trimEnd();
}

function scrubLatestAssistantEntry(entries: ChatEntry[]): ChatEntry[] {
  const idx = entries.reduceRight(
    (found, e, i) => (found === -1 && e.type === 'assistant' ? i : found),
    -1
  );
  if (idx === -1) {
    return entries;
  }

  const entry = entries[idx];
  if (entry.type !== 'assistant') {
    return entries;
  }

  const cleaned = stripTrailingMachinePayload(entry.content);
  if (cleaned === entry.content) {
    return entries;
  }

  const updated = [...entries];
  if (cleaned.length === 0) {
    updated.splice(idx, 1);
  } else {
    updated[idx] = { ...entry, content: cleaned };
  }
  return updated;
}

/** Marks any in-progress thinking entries as done when streaming ends. */
function finalizeThinkingEntries(entries: ChatEntry[]): ChatEntry[] {
  const hasStreaming = entries.some((e) => e.type === 'thinking' && e.status === 'streaming');
  if (!hasStreaming) {
    return entries;
  }
  const now = Date.now();
  return entries.map((e) =>
    e.type === 'thinking' && e.status === 'streaming'
      ? { ...e, status: 'done' as const, endedAt: now }
      : e
  );
}

/** Marks any in-progress thinking or tool entries as done when the turn completes. */
function finalizeAllEntries(entries: ChatEntry[]): ChatEntry[] {
  const needsUpdate = entries.some(
    (e) =>
      (e.type === 'thinking' && e.status === 'streaming') ||
      (e.type === 'tool' && (e.status === 'pending' || e.status === 'running'))
  );
  if (!needsUpdate) {
    return entries;
  }
  const now = Date.now();
  return entries.map((e) => {
    if (e.type === 'thinking' && e.status === 'streaming') {
      return { ...e, status: 'done' as const, endedAt: now };
    }
    if (e.type === 'tool' && (e.status === 'pending' || e.status === 'running')) {
      return { ...e, status: 'done' as const };
    }
    return e;
  });
}

/**
 * Shows a live-ticking elapsed time while a tool is running, then freezes
 * once endedAt is set. Updates every second.
 */
function LiveDuration({ startedAt, endedAt }: { startedAt: number; endedAt?: number }) {
  const [now, setNow] = useState(() => endedAt ?? Date.now());

  useEffect(() => {
    if (endedAt != null) {
      setNow(endedAt);
      return;
    }
    const id = setInterval(() => setNow(Date.now()), 100);
    return () => clearInterval(id);
  }, [endedAt]);

  return <>{formatDuration(now - startedAt)}</>;
}

const TOOL_STATUS_ICON: Record<ToolEntry['status'], string> = {
  pending: 'codicon-loading codicon-modifier-spin',
  running: 'codicon-loading codicon-modifier-spin',
  done: 'codicon-check',
  failed: 'codicon-error',
};

/** Collapsible block showing a tool invocation with status, input, result, and progress. */
function ToolBlock({
  name,
  status,
  input,
  result,
  progress,
  total,
  nested,
  startedAt,
  endedAt,
}: {
  name: string;
  status: 'pending' | 'running' | 'done' | 'failed';
  input?: Record<string, unknown>;
  result?: string;
  progress?: number;
  total?: number;
  nested?: boolean;
  startedAt?: number;
  endedAt?: number;
}) {
  const [expanded, setExpanded] = useState(false);
  const hasDetails = !!(input || result);
  const summary = summarizeToolInput(name, input);

  return (
    <div style={nested ? styles.toolBlockNested : styles.toolBlock}>
      <div style={styles.toolHeader} onClick={() => hasDetails && setExpanded((e) => !e)}>
        <span className={`codicon ${TOOL_STATUS_ICON[status]}`} style={{ marginRight: 6 }} />
        <span style={styles.toolName}>{formatToolName(name)}</span>
        {summary && <span style={styles.toolSummary}>{summary}</span>}
        {(status === 'pending' || status === 'running') && (
          <button
            onClick={(e) => {
              e.stopPropagation();
              vscode.postMessage({ type: 'cancelTurn' });
            }}
            style={styles.toolCancel}
            title={l10n.t('Cancel')}
          >
            <span className="codicon codicon-close" />
          </button>
        )}
        {startedAt != null && (
          <span style={styles.toolDuration}>
            <LiveDuration startedAt={startedAt} endedAt={endedAt} />
          </span>
        )}
        {hasDetails && (
          <span
            className={`codicon ${expanded ? 'codicon-chevron-up' : 'codicon-chevron-down'}`}
            style={{
              marginLeft:
                startedAt != null && endedAt != null
                  ? undefined
                  : status === 'done' || status === 'failed'
                    ? 'auto'
                    : undefined,
              opacity: 0.6,
              flexShrink: 0,
            }}
          />
        )}
      </div>
      {expanded && (
        <div style={styles.toolDetails}>
          {status === 'running' && typeof progress === 'number' && (
            <div style={styles.toolSection}>
              <div style={styles.toolSectionLabel}>{l10n.t('Progress')}</div>
              <div style={styles.toolProgress}>
                {total && total > 0
                  ? `${Math.round((progress / total) * 100)}% (${progress}/${total})`
                  : `${progress}`}
              </div>
            </div>
          )}
          {input && Object.keys(input).length > 0 && (
            <div style={styles.toolSection}>
              <div style={styles.toolSectionLabel}>{l10n.t('Input')}</div>
              <pre style={styles.toolResult}>{JSON.stringify(input, null, 2)}</pre>
            </div>
          )}
          {result && (
            <div style={styles.toolSection}>
              <div style={styles.toolSectionLabel}>{l10n.t('Result')}</div>
              <pre style={styles.toolResult}>{result}</pre>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * Groups all consecutive tool entries (any name) into a single group render item.
 * A lone tool entry with no adjacent tools is still rendered as a group (single-item group)
 * so the UI is consistent. Non-tool entries are always single items.
 */
type RenderItem = { kind: 'single'; entry: ChatEntry } | { kind: 'group'; tools: ToolEntry[] };

function groupConsecutiveTools(entries: ChatEntry[]): RenderItem[] {
  const result: RenderItem[] = [];
  let i = 0;
  while (i < entries.length) {
    const entry = entries[i];
    if (entry.type === 'tool') {
      const group: ToolEntry[] = [entry as ToolEntry];
      let j = i + 1;
      while (j < entries.length && entries[j].type === 'tool') {
        group.push(entries[j] as ToolEntry);
        j++;
      }
      result.push({ kind: 'group', tools: group });
      i = j;
    } else {
      result.push({ kind: 'single', entry });
      i++;
    }
  }
  return result;
}

/** Collapsible group of consecutive tool invocations (mixed names). */
function ToolGroup({ tools }: { tools: ToolEntry[] }) {
  const [expanded, setExpanded] = useState(false);
  const count = tools.length;

  const overallStatus: ToolEntry['status'] = tools.some((t) => t.status === 'failed')
    ? 'failed'
    : tools.some((t) => t.status === 'running' || t.status === 'pending')
      ? 'running'
      : 'done';

  // While running show the currently-active tool name; otherwise show a done summary.
  const activeToolName =
    overallStatus === 'running'
      ? formatToolName(
          (
            tools.find((t) => t.status === 'running' || t.status === 'pending') ??
            tools[tools.length - 1]
          ).name
        )
      : undefined;

  const headerLabel = activeToolName
    ? activeToolName
    : `${count} tool${count !== 1 ? 's' : ''} used`;

  // A single-tool group can still be expanded if it has details.
  const canExpand = count > 1 || !!(tools[0]?.input || tools[0]?.result);

  // Compute total wall-clock time across all tools: min(startedAt) → max(endedAt).
  const starts = tools.map((t) => t.startedAt).filter((v): v is number => v != null);
  const ends = tools.map((t) => t.endedAt).filter((v): v is number => v != null);
  const groupStartedAt = starts.length > 0 ? Math.min(...starts) : undefined;
  const groupEndedAt =
    ends.length === tools.length && tools.length > 0 ? Math.max(...ends) : undefined;

  return (
    <div style={styles.toolGroupBlock}>
      <div style={styles.toolGroupHeader} onClick={() => canExpand && setExpanded((e) => !e)}>
        <span className={`codicon ${TOOL_STATUS_ICON[overallStatus]}`} style={{ marginRight: 8 }} />
        <span style={styles.toolGroupName}>{headerLabel}</span>
        {groupStartedAt != null && (
          <span
            style={{
              marginLeft: 'auto',
              marginRight: canExpand ? 8 : 0,
              fontSize: 11,
              opacity: 0.5,
              fontFamily: 'var(--vscode-editor-font-family)',
              flexShrink: 0,
            }}
          >
            <LiveDuration startedAt={groupStartedAt} endedAt={groupEndedAt} />
          </span>
        )}
        {canExpand && (
          <span
            className={`codicon ${expanded ? 'codicon-chevron-up' : 'codicon-chevron-down'}`}
            style={{ marginLeft: groupStartedAt == null ? 'auto' : undefined, flexShrink: 0 }}
          />
        )}
      </div>
      {expanded && (
        <div style={styles.toolDetails}>
          {tools.map((tool) => (
            <ToolBlock
              key={tool.id}
              name={tool.name}
              status={tool.status}
              input={tool.input}
              result={tool.result}
              progress={tool.progress}
              total={tool.total}
              startedAt={tool.startedAt}
              endedAt={tool.endedAt}
              nested
            />
          ))}
        </div>
      )}
    </div>
  );
}

/** Renders an error banner with icon and message text. */
function ErrorMessage({ message }: { message: string }) {
  return (
    <div style={styles.errorBlock}>
      <span
        className="codicon codicon-error"
        style={{ marginRight: 6, flexShrink: 0, marginTop: 1 }}
      />
      <span style={{ minWidth: 0 }}>{message}</span>
    </div>
  );
}

const JOURNEY_STATUS_ICONS: Record<string, string> = {
  Thinking: 'codicon-sync~spin',
  Planning: 'codicon-list-tree',
  'Matching Agents': 'codicon-organization',
  'Awaiting Review': 'codicon-eye',
  'Plan Approved': 'codicon-check',
  Executing: 'codicon-run-all',
  Complete: 'codicon-pass-filled',
};

const JOURNEY_STATUS_COLORS: Record<string, string> = {
  Thinking: 'var(--vscode-charts-blue)',
  Planning: 'var(--vscode-charts-purple)',
  'Matching Agents': 'var(--vscode-charts-blue)',
  'Awaiting Review': 'var(--vscode-charts-yellow)',
  'Plan Approved': 'var(--vscode-charts-green)',
  Executing: 'var(--vscode-charts-orange)',
  Complete: 'var(--vscode-charts-green)',
};

/**
 * Maps a lifecycle eventStatus to a clearer sub-label when the backend sends
 * a vague or technical eventMessage (e.g. "Context Gathering").
 * Falls back to the original message for real dynamic messages from the backend.
 */
const JOURNEY_STATUS_FALLBACK_MESSAGES: Record<string, string> = {
  // 'Analyzing...' intentionally omitted — Thinking card in the static (post-stream)
  // view uses VAGUE_BACKEND_MESSAGES mapping below instead.
  Thinking: 'Done',
  Planning: 'Generating plan...',
  'Matching Agents': 'Agents Matched',
  'Awaiting Review': 'Reviewing...',
  'Plan Approved': 'Plan approved',
  Executing: 'Processing...',
  Complete: 'Done',
};

/** Known vague backend messages that should be replaced with clearer labels. */
const VAGUE_BACKEND_MESSAGES = new Set([
  'Context Gathering',
  'context gathering',
  'context_gathering',
  // Context Gathered signals the Thinking phase completed — show "Done" in history.
  'Context Gathered',
  'context gathered',
  'context_gathered',
  // Matching specialist agents is the live label, replace with completion label in history.
  'Matching specialist agents...',
]);

function getLifecycleDisplayMessage(eventStatus: string, eventMessage: string): string {
  if (VAGUE_BACKEND_MESSAGES.has(eventMessage.trim())) {
    return JOURNEY_STATUS_FALLBACK_MESSAGES[eventStatus] ?? 'Processing...';
  }
  return eventMessage;
}

function JourneyLifecycleCard({
  entry,
}: {
  entry: Extract<import('./types').ChatEntry, { type: 'journeyLifecycle' }>;
}) {
  const icon = JOURNEY_STATUS_ICONS[entry.eventStatus] ?? 'codicon-circle-outline';
  const color = JOURNEY_STATUS_COLORS[entry.eventStatus] ?? 'var(--vscode-foreground)';
  const stepName = typeof entry.data.step_name === 'string' ? entry.data.step_name : undefined;
  const stepNum = typeof entry.data.step_number === 'number' ? entry.data.step_number : undefined;
  const totalSteps =
    typeof entry.data.total_steps === 'number' ? entry.data.total_steps : undefined;
  const displayMessage = getLifecycleDisplayMessage(entry.eventStatus, entry.eventMessage);

  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '6px 0', opacity: 0.85 }}>
      <span className={`codicon ${icon}`} style={{ color, flexShrink: 0, fontSize: 14 }} />
      <div style={{ display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0 }}>
        <span
          style={{
            fontSize: 11,
            fontWeight: 600,
            color,
            textTransform: 'uppercase',
            letterSpacing: '0.04em',
          }}
        >
          {entry.eventStatus}
        </span>
        <span style={{ fontSize: 12, color: 'var(--vscode-foreground)', opacity: 0.8 }}>
          {displayMessage}
          {stepName && ` — ${stepName}`}
          {stepNum !== undefined && totalSteps !== undefined && ` (${stepNum}/${totalSteps})`}
        </span>
      </div>
    </div>
  );
}

function AdaptiveAgentNotificationBanner({
  entry,
}: {
  entry: Extract<import('./types').ChatEntry, { type: 'adaptiveAgentNotification' }>;
}) {
  const stepCount = entry.adaptiveAgentSteps?.length || 0;
  const stepNumbers = entry.adaptiveAgentSteps?.map(s => {
    // Clean up "Step Step: X" to just "X"
    const num = s.stepNumber.replace(/^Step\s+/i, '').replace(/^Step:\s*/i, '').trim();
    return num;
  }) || [];

  return (
    <div
      style={{
        background: 'linear-gradient(135deg, rgba(242, 201, 76, 0.08) 0%, rgba(242, 201, 76, 0.03) 100%)',
        border: '1px solid rgba(242, 201, 76, 0.3)',
        borderRadius: 8,
        padding: '16px 20px',
        margin: '12px 0',
        boxShadow: '0 2px 8px rgba(0, 0, 0, 0.1)',
      }}
    >
      <div style={{ display: 'flex', alignItems: 'flex-start', gap: 14 }}>
        <div
          style={{
            width: 36,
            height: 36,
            borderRadius: '50%',
            background: 'rgba(242, 201, 76, 0.15)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            flexShrink: 0,
          }}
        >
          <span
            className="codicon codicon-lightbulb"
            style={{
              color: '#f2c94c',
              fontSize: 18,
              fontWeight: 600,
            }}
          />
        </div>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div
            style={{
              fontSize: 14,
              fontWeight: 600,
              color: 'var(--vscode-foreground)',
              marginBottom: 8,
              letterSpacing: '0.01em',
            }}
          >
            🤖 Adaptive Agent Assignment Detected
          </div>
          <div
            style={{
              fontSize: 13,
              lineHeight: 1.6,
              color: 'var(--vscode-descriptionForeground)',
              marginBottom: 12,
            }}
          >
            {stepCount === 1 ? (
              <>
                The system has assigned a default adaptive agent to{' '}
                <strong style={{ color: 'var(--vscode-foreground)' }}>Step {stepNumbers[0]}</strong>.
              </>
            ) : (
              <>
                The system has assigned default adaptive agents to{' '}
                <strong style={{ color: 'var(--vscode-foreground)' }}>
                  {stepCount} steps
                </strong>
                {' '}({stepNumbers.map((num, i) => (
                  <span key={num}>
                    Step {num}{i < stepNumbers.length - 1 ? ', ' : ''}
                  </span>
                ))}).
              </>
            )}
          </div>
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 8,
              padding: '10px 14px',
              background: 'rgba(242, 201, 76, 0.12)',
              borderRadius: 6,
              border: '1px solid rgba(242, 201, 76, 0.2)',
            }}
          >
            <span
              className="codicon codicon-arrow-right"
              style={{
                color: '#f2c94c',
                fontSize: 14,
                flexShrink: 0,
              }}
            />
            <span
              style={{
                fontSize: 13,
                fontWeight: 500,
                color: 'var(--vscode-foreground)',
                lineHeight: 1.4,
              }}
            >
              <strong>Action Required:</strong> Click the{' '}
              <span
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 4,
                  padding: '2px 6px',
                  background: 'rgba(242, 201, 76, 0.2)',
                  borderRadius: 4,
                  fontSize: 12,
                  fontWeight: 600,
                }}
              >
                <span className="codicon codicon-robot" style={{ fontSize: 12, color: '#f2c94c' }} />
                adaptive agent icon
              </span>{' '}
              on {stepCount === 1 ? 'this step' : 'each step'} to create specialized agents tailored to your requirements
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}

function ContextGatheringCard({
  entry,
  selectedModel,
  activeChatId,
  pptGenerating,
  chatMode,
  onSend,
}: {
  entry: Extract<import('./types').ChatEntry, { type: 'contextGathering' }>;
  selectedModel: string;
  activeChatId?: string;
  pptGenerating?: boolean;
  chatMode: 'ask' | 'agent';
  onSend?: (text: string) => void;
}) {
  const questionField = entry.fields.find(
    (f) => f.fieldType === 'MULTI_SELECT' || f.options.length > 0
  );
  const freeTextField = entry.fields.find((f) => f.fieldType === 'TEXT');
  const [freeText, setFreeText] = useState('');
  const [clickedPpt, setClickedPpt] = useState(false);
  const [selectedLabel, setSelectedLabel] = useState<string | null>(null);

  const send = (text: string) => {
    if (onSend) {
      onSend(text);
    } else {
      vscode.postMessage({ type: 'sendPrompt', text, model: selectedModel, mode: chatMode });
    }
  };

  // When the user clicks "Yes, Generate PPT" (or any label containing "generate ppt"),
  // send a generatePpt message to the host instead of a text prompt so the host can
  // call the BFF generate-ppt endpoint directly and return a presigned URL.
  const handleOptionClick = (optLabel: string) => {
    setSelectedLabel(optLabel);
    const isPptOption = /yes.*generate.*ppt|generate.*ppt/i.test(optLabel);
    if (isPptOption && activeChatId) {
      setClickedPpt(true);
      vscode.postMessage({ type: 'generatePpt', chatId: activeChatId });
    } else {
      const reply = freeText.trim() ? `${optLabel} — ${freeText.trim()}` : optLabel;
      send(reply);
    }
  };

  const isGenerating = clickedPpt && pptGenerating;

  return (
    <div
      style={{
        border: '1px solid var(--vscode-panel-border)',
        borderRadius: 6,
        padding: '10px 12px',
        marginTop: 4,
        opacity: entry.answered ? 0.6 : 1,
      }}
    >
      {questionField && (
        <>
          <div
            style={{
              fontSize: 12,
              color: 'var(--vscode-foreground)',
              marginBottom: 8,
              fontWeight: 500,
            }}
          >
            {questionField.label}
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            {questionField.options.map((opt) => {
              const isPptOpt = /yes.*generate.*ppt|generate.*ppt/i.test(opt.label);
              const showSpinner = isPptOpt && isGenerating;
              const isDisabled = entry.answered || (isGenerating && !isPptOpt);
              return (
                <button
                  key={opt.value}
                  disabled={isDisabled || showSpinner}
                  onClick={() => handleOptionClick(opt.label)}
                  style={{
                    textAlign: 'left',
                    background: 'var(--vscode-button-secondaryBackground)',
                    color: 'var(--vscode-button-secondaryForeground)',
                    border:
                      opt.label === selectedLabel
                        ? '1px solid var(--vscode-focusBorder)'
                        : '1px solid var(--vscode-button-border, transparent)',
                    borderRadius: 4,
                    padding: '5px 10px',
                    fontSize: 12,
                    cursor: isDisabled || showSpinner ? 'default' : 'pointer',
                    display: 'flex',
                    alignItems: 'center',
                    gap: 6,
                    opacity: isDisabled && !showSpinner ? 0.5 : 1,
                  }}
                >
                  {showSpinner && (
                    <span
                      className="codicon codicon-loading codicon-modifier-spin"
                      style={{ fontSize: 12, flexShrink: 0 }}
                    />
                  )}
                  {opt.label}
                  {showSpinner && <span style={{ fontSize: 11, opacity: 0.7 }}>{l10n.t('Generating…')}</span>}
                </button>
              );
            })}
          </div>
        </>
      )}
      {freeTextField && !entry.answered && (
        <div style={{ marginTop: 8, display: 'flex', gap: 6 }}>
          <input
            type="text"
            placeholder={freeTextField.label}
            value={freeText}
            onChange={(e) => setFreeText(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && freeText.trim()) {
                send(freeText.trim());
              }
            }}
            style={{
              flex: 1,
              background: 'var(--vscode-input-background)',
              color: 'var(--vscode-input-foreground)',
              border: '1px solid var(--vscode-input-border)',
              borderRadius: 4,
              padding: '4px 8px',
              fontSize: 12,
            }}
          />
          <button
            onClick={() => {
              if (freeText.trim()) {
                send(freeText.trim());
              }
            }}
            style={{
              background: 'var(--vscode-button-background)',
              color: 'var(--vscode-button-foreground)',
              border: 'none',
              borderRadius: 4,
              padding: '4px 10px',
              fontSize: 12,
              cursor: 'pointer',
            }}
          >
            Send
          </button>
        </div>
      )}
    </div>
  );
}

const ENTRY_RENDERERS: Partial<Record<ChatEntry['type'], (entry: ChatEntry) => ReactNode>> = {
  user: (e) => {
    if (e.type !== 'user') {
      return null;
    }
    return <UserMessage key={e.id} content={e.content} attachmentFilename={e.attachmentFilename} />;
  },
  assistant: (e) => {
    if (e.type !== 'assistant') {
      return null;
    }
    return <AssistantMessage key={e.id} content={e.content} />;
  },
  tool: (e) => {
    if (e.type !== 'tool') {
      return null;
    }
    return (
      <ToolBlock
        key={e.id}
        name={e.name}
        status={e.status}
        input={e.input}
        result={e.result}
        progress={e.progress}
        total={e.total}
        startedAt={e.startedAt}
        endedAt={e.endedAt}
      />
    );
  },
  thinking: (e) => {
    if (e.type !== 'thinking') {
      return null;
    }
    return (
      <ThinkingBlockEntry
        key={e.id}
        content={e.content}
        status={e.status}
        startedAt={e.startedAt}
        endedAt={e.endedAt}
      />
    );
  },
  error: (e) => {
    if (e.type !== 'error') {
      return null;
    }
    return <ErrorMessage key={e.id} message={e.message} />;
  },
  journeyLifecycle: (e) => {
    if (e.type !== 'journeyLifecycle') {
      return null;
    }
    return <JourneyLifecycleCard key={e.id} entry={e} />;
  },
  adaptiveAgentNotification: (e) => {
    if (e.type !== 'adaptiveAgentNotification') {
      return null;
    }
    return <AdaptiveAgentNotificationBanner key={e.id} entry={e} />;
  },
  executionPayloadReady: () => null,
  contextGathering: undefined,
  pptReady: (e) => {
    if (e.type !== 'pptReady') {
      return null;
    }
    return (
      <div
        key={e.id}
        style={{
          border: '1px solid var(--vscode-panel-border)',
          borderRadius: 6,
          padding: '10px 14px',
          marginTop: 4,
          display: 'flex',
          alignItems: 'center',
          gap: 10,
        }}
      >
        <span
          className="codicon codicon-file-pdf"
          style={{ fontSize: 20, flexShrink: 0, color: 'var(--vscode-charts-green)' }}
        />
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 4 }}>{l10n.t('Presentation Ready')}</div>
          <button
            onClick={() =>
              vscode.postMessage({
                type: 'downloadPpt',
                presignedUrl: e.presignedUrl,
                chatId: e.chatId,
              })
            }
            style={{
              fontSize: 12,
              color: 'var(--vscode-textLink-foreground)',
              textDecoration: 'underline',
              background: 'none',
              border: 'none',
              padding: 0,
              cursor: 'pointer',
            }}
          >
            {l10n.t('Download PPT')}
          </button>
        </div>
      </div>
    );
  },
  pptError: (e) => {
    if (e.type !== 'pptError') {
      return null;
    }
    return <ErrorMessage key={e.id} message={e.message} />;
  },
};

/** Adaptive agent actions are handled via notifications — no journey action card in chat. */
const ADAPTIVE_AGENT_JOURNEY_ACTIONS = new Set([
  'configure_adaptive_agent',
  'build_adaptive_agent',
  'deploy_adaptive_agent',
  'test_adaptive_agent',
]);

const JOURNEY_ACTION_BUILDERS: Record<
  string,
  (base: JourneyActionBase, msg: JourneyActionMsg) => ChatEntry
> = {
  remove: (base, msg) => {
    const m = msg as Extract<JourneyActionMsg, { action: 'remove' }>;
    return { ...base, action: 'remove', nodeId: m.nodeId, nodeType: m.nodeType, label: m.label };
  },
  update: (base, msg) => {
    const m = msg as Extract<JourneyActionMsg, { action: 'update' }>;
    return {
      ...base,
      action: 'update',
      nodeId: m.nodeId,
      nodeType: m.nodeType,
      label: m.label,
      data: m.data,
    };
  },
  mapAgent: (base, msg) => {
    const m = msg as Extract<JourneyActionMsg, { action: 'mapAgent' }>;
    return {
      ...base,
      action: 'mapAgent',
      nodeId: m.nodeId,
      label: m.label,
      agentId: m.agentId,
      agentName: m.agentName,
      provider: m.provider,
      model: m.model,
    };
  },
  removeAgentMapping: (base, msg) => {
    const m = msg as Extract<JourneyActionMsg, { action: 'removeAgentMapping' }>;
    return { ...base, action: 'removeAgentMapping', nodeId: m.nodeId, label: m.label };
  },
  addUser: (base, msg) => {
    const m = msg as Extract<JourneyActionMsg, { action: 'addUser' }>;
    return {
      ...base,
      action: 'addUser',
      nodeId: m.nodeId,
      label: m.label,
      userName: m.userName,
      role: m.role,
    };
  },
  removeUser: (base, msg) => {
    const m = msg as Extract<JourneyActionMsg, { action: 'removeUser' }>;
    return {
      ...base,
      action: 'removeUser',
      nodeId: m.nodeId,
      label: m.label,
      userName: m.userName,
    };
  },
  add: (base, msg) => {
    const m = msg as Extract<JourneyActionMsg, { action: 'add' }>;
    return {
      ...base,
      action: 'add',
      nodeType: m.nodeType,
      label: m.label,
      sourceNodeId: m.sourceNodeId,
      description: m.description,
    };
  },
  addPhase: (base, msg) => {
    const m = msg as Extract<JourneyActionMsg, { action: 'addPhase' }>;
    return {
      ...base,
      action: 'addPhase',
      label: m.label,
      description: m.description,
      insertAfterPhaseName: m.insertAfterPhaseName,
    };
  },
  removePhase: (base, msg) => {
    const m = msg as Extract<JourneyActionMsg, { action: 'removePhase' }>;
    return { ...base, action: 'removePhase', label: m.label };
  },
  modifyStep: (base, msg) => {
    const m = msg as Extract<JourneyActionMsg, { action: 'modifyStep' }>;
    return {
      ...base,
      action: 'modifyStep',
      nodeId: m.nodeId,
      label: m.label,
      phaseName: m.phaseName,
      subPhaseName: m.subPhaseName,
    };
  },
  executeWorkflow: (base, msg) => {
    const m = msg as Extract<JourneyActionMsg, { action: 'executeWorkflow' }>;
    return { ...base, action: 'executeWorkflow', nodeId: m.nodeId, label: m.label };
  },
  stopWorkflow: (base, msg) => {
    const m = msg as Extract<JourneyActionMsg, { action: 'stopWorkflow' }>;
    return { ...base, action: 'stopWorkflow', nodeId: m.nodeId, label: m.label };
  },
  pauseWorkflow: (base, msg) => {
    const m = msg as Extract<JourneyActionMsg, { action: 'pauseWorkflow' }>;
    return { ...base, action: 'pauseWorkflow', nodeId: m.nodeId, label: m.label };
  },
  resumeWorkflow: (base, msg) => {
    const m = msg as Extract<JourneyActionMsg, { action: 'resumeWorkflow' }>;
    return { ...base, action: 'resumeWorkflow', nodeId: m.nodeId, label: m.label };
  },
  refine_adaptive_agent_instruction: (base, _msg) => ({
    ...base,
    action: 'refine_adaptive_agent_instruction' as const,
  }),
};

const NODE_TYPE_ICONS: Record<string, string> = {
  trigger: 'codicon-zap',
  agent: 'codicon-hubot',
  resource: 'codicon-package',
  decision: 'codicon-git-compare',
  action: 'codicon-play',
};

/** Renders a journey action card (add/remove/update node, agent mapping, etc.). */
function JourneyActionCard(props: JourneyActionCardProps) {
  if (props.action === 'remove') {
    const icon = (props.nodeType && NODE_TYPE_ICONS[props.nodeType]) ?? 'codicon-trash';
    const title = props.nodeType ? `Remove ${props.nodeType} node` : 'Remove node';
    return (
      <div style={styles.journeyCard}>
        <div style={styles.journeyCardHeader}>
          <span className={`codicon ${icon}`} style={{ fontSize: 16, flexShrink: 0 }} />
          <div>
            <div style={styles.journeyCardTitle}>{title}</div>
            {props.label && <div style={styles.journeyCardLabel}>{props.label}</div>}
          </div>
        </div>
        <div style={styles.journeyCardMeta}>
          <span className="codicon codicon-close" style={{ fontSize: 10, opacity: 0.5 }} />
          <span>{props.nodeId}</span>
        </div>
      </div>
    );
  }

  if (props.action === 'update') {
    const icon = (props.nodeType && NODE_TYPE_ICONS[props.nodeType]) ?? 'codicon-edit';
    const title = props.nodeType ? `Update ${props.nodeType} node` : 'Update node';
    const fields = Object.entries(props.data)
      .map(([k, v]) => `${k}: ${v}`)
      .join(', ');
    return (
      <div style={styles.journeyCard}>
        <div style={styles.journeyCardHeader}>
          <span className={`codicon ${icon}`} style={{ fontSize: 16, flexShrink: 0 }} />
          <div>
            <div style={styles.journeyCardTitle}>{title}</div>
            {props.label && <div style={styles.journeyCardLabel}>{props.label}</div>}
          </div>
        </div>
        {fields && <div style={styles.journeyCardDesc}>{fields}</div>}
        <div style={styles.journeyCardMeta}>
          <span className="codicon codicon-edit" style={{ fontSize: 10, opacity: 0.5 }} />
          <span>{props.nodeId}</span>
        </div>
      </div>
    );
  }

  if (props.action === 'mapAgent') {
    const agentDisplay = props.agentName ?? props.agentId;
    const detail = [props.provider, props.model].filter(Boolean).join(' / ');
    return (
      <div style={styles.journeyCard}>
        <div style={styles.journeyCardHeader}>
          <span className="codicon codicon-hubot" style={{ fontSize: 16, flexShrink: 0 }} />
          <div>
            <div style={styles.journeyCardTitle}>{l10n.t('Map agent')}</div>
            <div style={styles.journeyCardLabel}>{agentDisplay}</div>
          </div>
        </div>
        {detail && <div style={styles.journeyCardDesc}>{detail}</div>}
        <div style={styles.journeyCardMeta}>
          <span className="codicon codicon-arrow-right" style={{ fontSize: 10, opacity: 0.5 }} />
          <span>for {props.label ?? props.nodeId}</span>
        </div>
      </div>
    );
  }

  if (props.action === 'removeAgentMapping') {
    return (
      <div style={styles.journeyCard}>
        <div style={styles.journeyCardHeader}>
          <span className="codicon codicon-close" style={{ fontSize: 16, flexShrink: 0 }} />
          <div>
            <div style={styles.journeyCardTitle}>Remove agent mapping</div>
            {props.label && <div style={styles.journeyCardLabel}>{props.label}</div>}
          </div>
        </div>
        <div style={styles.journeyCardMeta}>
          <span className="codicon codicon-hubot" style={{ fontSize: 10, opacity: 0.5 }} />
          <span>{props.nodeId}</span>
        </div>
      </div>
    );
  }

  if (props.action === 'addUser') {
    const roleStr = props.role ? ` (${props.role})` : '';
    return (
      <div style={styles.journeyCard}>
        <div style={styles.journeyCardHeader}>
          <span className="codicon codicon-person-add" style={{ fontSize: 16, flexShrink: 0 }} />
          <div>
            <div style={styles.journeyCardTitle}>{l10n.t('Add user')}</div>
            <div style={styles.journeyCardLabel}>
              {props.userName}
              {roleStr}
            </div>
          </div>
        </div>
        <div style={styles.journeyCardMeta}>
          <span className="codicon codicon-arrow-right" style={{ fontSize: 10, opacity: 0.5 }} />
          <span>{props.label ?? props.nodeId}</span>
        </div>
      </div>
    );
  }

  if (props.action === 'removeUser') {
    return (
      <div style={styles.journeyCard}>
        <div style={styles.journeyCardHeader}>
          <span className="codicon codicon-person" style={{ fontSize: 16, flexShrink: 0 }} />
          <div>
            <div style={styles.journeyCardTitle}>{l10n.t('Remove user')}</div>
            <div style={styles.journeyCardLabel}>{props.userName}</div>
          </div>
        </div>
        <div style={styles.journeyCardMeta}>
          <span className="codicon codicon-close" style={{ fontSize: 10, opacity: 0.5 }} />
          <span>{props.label ?? props.nodeId}</span>
        </div>
      </div>
    );
  }

  if (props.action === 'mapTool') {
    const toolDisplay = props.toolName ?? props.toolId;
    return (
      <div style={styles.journeyCard}>
        <div style={styles.journeyCardHeader}>
          <span className="codicon codicon-tools" style={{ fontSize: 16, flexShrink: 0 }} />
          <div>
            <div style={styles.journeyCardTitle}>{l10n.t('Map tool')}</div>
            <div style={styles.journeyCardLabel}>{toolDisplay}</div>
          </div>
        </div>
        {props.serverName && <div style={styles.journeyCardDesc}>{props.serverName}</div>}
        <div style={styles.journeyCardMeta}>
          <span className="codicon codicon-arrow-right" style={{ fontSize: 10, opacity: 0.5 }} />
          <span>{props.label ?? props.nodeId}</span>
        </div>
      </div>
    );
  }

  if (props.action === 'removeToolMapping') {
    return (
      <div style={styles.journeyCard}>
        <div style={styles.journeyCardHeader}>
          <span className="codicon codicon-close" style={{ fontSize: 16, flexShrink: 0 }} />
          <div>
            <div style={styles.journeyCardTitle}>{l10n.t('Remove tool mapping')}</div>
            {props.label && <div style={styles.journeyCardLabel}>{props.label}</div>}
          </div>
        </div>
        <div style={styles.journeyCardMeta}>
          <span className="codicon codicon-tools" style={{ fontSize: 10, opacity: 0.5 }} />
          <span>{props.nodeId}</span>
        </div>
      </div>
    );
  }

  if (props.action === 'useAlternateAgent') {
    return (
      <div style={styles.journeyCard}>
        <div style={styles.journeyCardHeader}>
          <span className="codicon codicon-arrow-swap" style={{ fontSize: 16, flexShrink: 0 }} />
          <div>
            <div style={styles.journeyCardTitle}>{l10n.t('Override step agent')}</div>
            {props.label && <div style={styles.journeyCardLabel}>{props.label}</div>}
          </div>
        </div>
      </div>
    );
  }

  if (props.action === 'clearStepAgent') {
    return (
      <div style={styles.journeyCard}>
        <div style={styles.journeyCardHeader}>
          <span className="codicon codicon-circle-slash" style={{ fontSize: 16, flexShrink: 0 }} />
          <div>
            <div style={styles.journeyCardTitle}>{l10n.t('Remove agent mapping')}</div>
            {props.label && <div style={styles.journeyCardLabel}>{props.label}</div>}
          </div>
        </div>
      </div>
    );
  }

  if (props.action === 'executeWorkflow') {
    return (
      <div style={styles.journeyCard}>
        <div style={styles.journeyCardHeader}>
          <span className="codicon codicon-run" style={{ fontSize: 16, flexShrink: 0 }} />
          <div>
            <div style={styles.journeyCardTitle}>{l10n.t('Execute workflow')}</div>
            {props.label && <div style={styles.journeyCardLabel}>{props.label}</div>}
          </div>
        </div>
      </div>
    );
  }

  if (props.action === 'stopWorkflow') {
    return (
      <div style={styles.journeyCard}>
        <div style={styles.journeyCardHeader}>
          <span className="codicon codicon-debug-stop" style={{ fontSize: 16, flexShrink: 0 }} />
          <div>
            <div style={styles.journeyCardTitle}>Stop workflow</div>
            {props.label && <div style={styles.journeyCardLabel}>{props.label}</div>}
          </div>
        </div>
      </div>
    );
  }

  if (props.action === 'addPhase') {
    const posLabel =
      props.insertAfterPhaseName === null
        ? 'at the beginning'
        : typeof props.insertAfterPhaseName === 'string'
          ? `after "${props.insertAfterPhaseName}"`
          : 'at the end';
    return (
      <div style={styles.journeyCard}>
        <div style={styles.journeyCardHeader}>
          <span className="codicon codicon-add" style={{ fontSize: 16, flexShrink: 0 }} />
          <div>
            <div style={styles.journeyCardTitle}>{l10n.t('Add phase')}</div>
            <div style={styles.journeyCardLabel}>{props.label}</div>
          </div>
        </div>
        {props.description && <div style={styles.journeyCardDesc}>{props.description}</div>}
        <div style={styles.journeyCardMeta}>
          <span className="codicon codicon-arrow-right" style={{ fontSize: 10, opacity: 0.5 }} />
          <span>Insert {posLabel}</span>
        </div>
      </div>
    );
  }

  if (props.action === 'removePhase') {
    return (
      <div style={styles.journeyCard}>
        <div style={styles.journeyCardHeader}>
          <span className="codicon codicon-trash" style={{ fontSize: 16, flexShrink: 0 }} />
          <div>
            <div style={styles.journeyCardTitle}>{l10n.t('Remove phase')}</div>
            <div style={styles.journeyCardLabel}>{props.label}</div>
          </div>
        </div>
      </div>
    );
  }

  if (props.action === 'modifyStep') {
    return (
      <div style={styles.journeyCard}>
        <div style={styles.journeyCardHeader}>
          <span className="codicon codicon-edit" style={{ fontSize: 16, flexShrink: 0 }} />
          <div>
            <div style={styles.journeyCardTitle}>{l10n.t('Modify step')}</div>
            {props.label && <div style={styles.journeyCardLabel}>{props.label}</div>}
          </div>
        </div>
        {(props.phaseName || props.subPhaseName) && (
          <div style={styles.journeyCardMeta}>
            <span className="codicon codicon-layers" style={{ fontSize: 10, opacity: 0.5 }} />
            <span>{[props.phaseName, props.subPhaseName].filter(Boolean).join(' · ')}</span>
          </div>
        )}
      </div>
    );
  }

  if (props.action === 'pauseWorkflow' || props.action === 'resumeWorkflow') {
    const isPause = props.action === 'pauseWorkflow';
    return (
      <div style={styles.journeyCard}>
        <div style={styles.journeyCardHeader}>
          <span className={`codicon ${isPause ? 'codicon-debug-pause' : 'codicon-play'}`} style={{ fontSize: 16, flexShrink: 0 }} />
          <div>
            <div style={styles.journeyCardTitle}>{isPause ? l10n.t('Pause workflow') : l10n.t('Resume workflow')}</div>
          </div>
        </div>
      </div>
    );
  }

  if (props.action === 'configure_adaptive_agent') {
    return (
      <div style={styles.journeyCard}>
        <div style={styles.journeyCardHeader}>
          <span className="codicon codicon-symbol-event" style={{ fontSize: 16, flexShrink: 0, color: '#f2c94c' }} />
          <div>
            <div style={styles.journeyCardTitle}>Configure Adaptive Agent</div>
            {props.label && <div style={styles.journeyCardLabel}>{props.label}</div>}
          </div>
        </div>
        {props.nodeId && (
          <div style={styles.journeyCardMeta}>
            <span className="codicon codicon-settings-gear" style={{ fontSize: 10, opacity: 0.5 }} />
            <span>Custom configuration</span>
          </div>
        )}
      </div>
    );
  }

  if (props.action === 'build_adaptive_agent') {
    return (
      <div style={styles.journeyCard}>
        <div style={styles.journeyCardHeader}>
          <span className="codicon codicon-tools" style={{ fontSize: 16, flexShrink: 0, color: '#0098ff' }} />
          <div>
            <div style={styles.journeyCardTitle}>Build Adaptive Agent</div>
            <div style={styles.journeyCardLabel}>{props.agent_id}</div>
          </div>
        </div>
        <div style={styles.journeyCardMeta}>
          <span className="codicon codicon-package" style={{ fontSize: 10, opacity: 0.5 }} />
          <span>Building Docker image</span>
        </div>
      </div>
    );
  }

  if (props.action === 'deploy_adaptive_agent') {
    return (
      <div style={styles.journeyCard}>
        <div style={styles.journeyCardHeader}>
          <span className="codicon codicon-rocket" style={{ fontSize: 16, flexShrink: 0, color: '#89d185' }} />
          <div>
            <div style={styles.journeyCardTitle}>Deploy Adaptive Agent</div>
            <div style={styles.journeyCardLabel}>{props.agent_id}</div>
          </div>
        </div>
        <div style={styles.journeyCardMeta}>
          <span className="codicon codicon-vm" style={{ fontSize: 10, opacity: 0.5 }} />
          <span>Deploying to Kubernetes</span>
        </div>
      </div>
    );
  }

  if (props.action === 'test_adaptive_agent') {
    return (
      <div style={styles.journeyCard}>
        <div style={styles.journeyCardHeader}>
          <span className="codicon codicon-beaker" style={{ fontSize: 16, flexShrink: 0, color: '#c586c0' }} />
          <div>
            <div style={styles.journeyCardTitle}>Test Adaptive Agent</div>
            <div style={styles.journeyCardLabel}>{props.agent_id}</div>
          </div>
        </div>
        <div style={styles.journeyCardMeta}>
          <span className="codicon codicon-check" style={{ fontSize: 10, opacity: 0.5 }} />
          <span>Running agent tests</span>
        </div>
      </div>
    );
  }

  if (props.action === 'refine_adaptive_agent_instruction') {
    return (
      <div style={styles.journeyCard}>
        <div style={styles.journeyCardHeader}>
          <span className="codicon codicon-sparkle" style={{ fontSize: 16, flexShrink: 0, color: '#4ec9b0' }} />
          <div>
            <div style={styles.journeyCardTitle}>Refine Agent Instructions</div>
            <div style={styles.journeyCardLabel}>Refining with AI...</div>
          </div>
        </div>
        <div style={styles.journeyCardMeta}>
          <span className="codicon codicon-loading codicon-modifier-spin" style={{ fontSize: 10, opacity: 0.5 }} />
          <span>Improving instructions</span>
        </div>
      </div>
    );
  }

  const icon = NODE_TYPE_ICONS[props.nodeType] ?? 'codicon-add';
  return (
    <div style={styles.journeyCard}>
      <div style={styles.journeyCardHeader}>
        <span className={`codicon ${icon}`} style={{ fontSize: 16, flexShrink: 0 }} />
        <div>
          <div style={styles.journeyCardTitle}>Add {props.nodeType} node</div>
          <div style={styles.journeyCardLabel}>{props.label}</div>
        </div>
      </div>
      {props.description && <div style={styles.journeyCardDesc}>{props.description}</div>}
      <div style={styles.journeyCardMeta}>
        <span className="codicon codicon-arrow-right" style={{ fontSize: 10, opacity: 0.5 }} />
        <span>from {props.sourceNodeId}</span>
      </div>
    </div>
  );
}

/** Maps JSON Schema type to elicitation field type (boolean, number, select, etc.). */
function getFieldType(schema: FieldSchema): string {
  if (schema.type === 'array') {
    return 'multiselect';
  }
  if (schema.type === 'boolean') {
    return 'boolean';
  }
  if (schema.type === 'number' || schema.type === 'integer') {
    return 'number';
  }
  if (schema.type === 'string') {
    if (Array.isArray(schema.enum)) {
      return 'select';
    }
    if (Array.isArray(schema.oneOf)) {
      return 'select';
    }
    return 'string';
  }
  return 'string';
}

/** Extracts select options from schema enum or oneOf. */
function getSelectOptions(schema: FieldSchema): SelectOption[] {
  if (Array.isArray(schema.enum)) {
    const names = Array.isArray(schema.enumNames) ? schema.enumNames : [];
    return (schema.enum as string[]).map((v, i) => ({
      value: v,
      label: (names[i] as string) ?? v,
    }));
  }
  if (Array.isArray(schema.oneOf)) {
    return (schema.oneOf as { const: string; title?: string }[]).map((o) => ({
      value: o.const,
      label: o.title ?? o.const,
    }));
  }
  return [];
}

/** Extracts multiselect options from schema items enum or anyOf. */
function getMultiSelectOptions(schema: FieldSchema): SelectOption[] {
  const items = schema.items as FieldSchema | undefined;
  if (!items) {
    return [];
  }
  if (Array.isArray(items.enum)) {
    return (items.enum as string[]).map((v) => ({ value: v, label: v }));
  }
  if (Array.isArray(items.anyOf)) {
    return (items.anyOf as { const: string; title?: string }[]).map((o) => ({
      value: o.const,
      label: o.title ?? o.const,
    }));
  }
  return [];
}

/** Returns the default value for an elicitation field based on its schema type. */
function getDefaultValue(schema: FieldSchema): ElicitationFieldValue {
  const ft = getFieldType(schema);
  if (schema.default !== undefined) {
    return schema.default as ElicitationFieldValue;
  }
  switch (ft) {
    case 'boolean':
      return false;
    case 'number':
      return '';
    case 'multiselect':
      return [] as string[];
    default:
      return '';
  }
}

/** Renders a single form field within an elicitation card (text, select, checkbox, etc.). */
function ElicitationField({
  name,
  schema,
  value,
  onChange,
  required,
  disabled,
  onInferContext,
  inferring,
}: {
  name: string;
  schema: FieldSchema;
  value: ElicitationFieldValue;
  onChange: (name: string, value: ElicitationFieldValue) => void;
  required: boolean;
  disabled: boolean;
  onInferContext?: (fieldName: string) => void;
  inferring?: boolean;
}) {
  const fieldType = getFieldType(schema);
  const title = (schema.title as string) ?? name;
  const description = schema.description as string | undefined;

  const labelEl = (
    <label style={styles.elicitLabel}>
      {title}
      {required && <span style={styles.elicitRequired}>*</span>}
    </label>
  );

  const descEl = description ? <div style={styles.elicitFieldDesc}>{description}</div> : null;

  switch (fieldType) {
    case 'boolean':
      return (
        <div style={styles.elicitField}>
          <label style={styles.elicitCheckboxLabel}>
            <input
              type="checkbox"
              className="elicit-checkbox"
              checked={value === true}
              onChange={(e) => onChange(name, e.target.checked)}
              disabled={disabled}
            />
            <span>{title}</span>
            {required && <span style={styles.elicitRequired}>*</span>}
          </label>
          {descEl}
        </div>
      );

    case 'number':
      return (
        <div style={styles.elicitField}>
          {labelEl}
          {descEl}
          <input
            type="number"
            value={value === '' ? '' : Number(value)}
            onChange={(e) => {
              const raw = e.target.value;
              if (raw === '') {
                onChange(name, '');
              } else {
                onChange(name, schema.type === 'integer' ? parseInt(raw, 10) : parseFloat(raw));
              }
            }}
            min={schema.minimum as number | undefined}
            max={schema.maximum as number | undefined}
            step={schema.type === 'integer' ? 1 : undefined}
            disabled={disabled}
            style={styles.elicitInput}
          />
        </div>
      );

    case 'select': {
      const options = getSelectOptions(schema);
      return (
        <div style={styles.elicitField}>
          {labelEl}
          {descEl}
          <select
            value={value as string}
            onChange={(e) => onChange(name, e.target.value)}
            disabled={disabled}
            style={styles.elicitSelect}
          >
            <option value="">{l10n.t('Select...')}</option>
            {options.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        </div>
      );
    }

    case 'multiselect': {
      const options = getMultiSelectOptions(schema);
      const selected = Array.isArray(value) ? value : [];
      return (
        <div style={styles.elicitField}>
          {labelEl}
          {descEl}
          <div style={styles.elicitCheckboxGroup}>
            {options.map((o) => (
              <label key={o.value} style={styles.elicitCheckboxLabel}>
                <input
                  type="checkbox"
                  className="elicit-checkbox"
                  checked={selected.includes(o.value)}
                  onChange={(e) => {
                    const next = e.target.checked
                      ? [...selected, o.value]
                      : selected.filter((v) => v !== o.value);
                    onChange(name, next);
                  }}
                  disabled={disabled}
                />
                <span>{o.label}</span>
              </label>
            ))}
          </div>
        </div>
      );
    }

    default:
      return (
        <div style={styles.elicitField}>
          <div style={styles.elicitFieldHeader}>
            {labelEl}
            {onInferContext && !disabled && (
              <button
                onClick={() => onInferContext(name)}
                disabled={inferring}
                style={styles.inferButton}
                title={l10n.t('Populate from journey and plan data')}
              >
                {inferring ? (
                  <span
                    className="codicon codicon-loading codicon-modifier-spin"
                    style={{ fontSize: 12 }}
                  />
                ) : (
                  <span className="codicon codicon-sparkle" style={{ fontSize: 12 }} />
                )}
                <span>{inferring ? l10n.t('Loading...') : l10n.t('Infer from Context')}</span>
              </button>
            )}
          </div>
          {descEl}
          <textarea
            value={value as string}
            onChange={(e) => onChange(name, e.target.value)}
            disabled={disabled}
            placeholder={title}
            rows={3}
            style={styles.elicitTextarea}
          />
        </div>
      );
  }
}

/** Full elicitation form card with dynamic fields, submit/decline/cancel actions. */
function ElicitationForm({
  requestId,
  message,
  schema,
  status,
  submittedAction,
  submittedContent,
  onRespond,
}: {
  requestId: string;
  message: string;
  schema: ElicitationSchema;
  status: 'pending' | 'submitted';
  submittedAction?: 'accept' | 'decline' | 'cancel';
  submittedContent?: Record<string, unknown>;
  onRespond: (
    requestId: string,
    action: 'accept' | 'decline' | 'cancel',
    content?: Record<string, ElicitationFieldValue>
  ) => void;
}) {
  const properties = schema.properties ?? {};
  const requiredFields = new Set(schema.required ?? []);
  const fieldNames = Object.keys(properties);
  const disabled = status === 'submitted';

  const [values, setValues] = useState<Record<string, ElicitationFieldValue>>(() => {
    const initial: Record<string, ElicitationFieldValue> = {};
    for (const [key, fieldSchema] of Object.entries(properties)) {
      // Restore persisted submitted values when re-mounting a submitted form.
      initial[key] =
        (submittedContent?.[key] as ElicitationFieldValue) ?? getDefaultValue(fieldSchema);
    }
    return initial;
  });

  const [inferringField, setInferringField] = useState<string | null>(null);

  const handleInferContext = useCallback(
    (fieldName: string) => {
      if (disabled || inferringField) {
        return;
      }
      setInferringField(fieldName);
      vscode.postMessage({ type: 'gatherAgentContext' });
    },
    [disabled, inferringField]
  );

  useEffect(() => {
    if (!inferringField) {
      return;
    }
    const handler = (event: MessageEvent) => {
      if (!isRecord(event.data) || event.data.type !== 'agentContextResult') {
        return;
      }
      const context = typeof event.data.context === 'string' ? event.data.context : '';
      setValues((prev) => ({ ...prev, [inferringField]: context }));
      setInferringField(null);
    };
    window.addEventListener('message', handler);
    return () => window.removeEventListener('message', handler);
  }, [inferringField]);

  const handleChange = useCallback(
    (name: string, value: ElicitationFieldValue) => {
      if (disabled) {
        return;
      }
      setValues((prev) => ({ ...prev, [name]: value }));
    },
    [disabled]
  );

  const handleSubmit = useCallback(() => {
    const content: Record<string, ElicitationFieldValue> = {};
    for (const [key, val] of Object.entries(values)) {
      if (val !== '' && val !== undefined) {
        content[key] = val;
      }
    }
    vscode.postMessage({
      type: 'elicitationResponse',
      requestId,
      action: 'accept',
      content,
    });
    onRespond(requestId, 'accept', content);
  }, [requestId, values, onRespond]);

  const handleDecline = useCallback(() => {
    vscode.postMessage({
      type: 'elicitationResponse',
      requestId,
      action: 'decline',
    });
    onRespond(requestId, 'decline');
  }, [requestId, onRespond]);

  const handleCancel = useCallback(() => {
    vscode.postMessage({
      type: 'elicitationResponse',
      requestId,
      action: 'cancel',
    });
    onRespond(requestId, 'cancel');
  }, [requestId, onRespond]);

  const isApproval = fieldNames.length === 0;

  const actionLabel =
    submittedAction === 'accept'
      ? isApproval
        ? l10n.t('Approved')
        : l10n.t('Submitted')
      : submittedAction === 'decline'
        ? l10n.t('Declined')
        : submittedAction === 'cancel'
          ? l10n.t('Dismissed')
          : undefined;

  return (
    <div style={styles.elicitCard}>
      <div style={styles.elicitHeader}>
        <span
          className={`codicon ${disabled ? 'codicon-check' : 'codicon-question'}`}
          style={{ fontSize: 14, flexShrink: 0 }}
        />
        <span style={styles.elicitTitle}>
          {isApproval ? l10n.t('Approval requested') : l10n.t('Input requested')}
        </span>
        {!disabled && (
          <button onClick={handleCancel} style={styles.elicitDismiss} title={l10n.t('Dismiss')}>
            <span className="codicon codicon-close" />
          </button>
        )}
      </div>

      <div style={styles.elicitMessage}>{message}</div>

      {fieldNames.length > 0 && (
        <div style={styles.elicitFields}>
          {fieldNames.map((key) => {
            const fieldSchema = properties[key];
            const isStringField = getFieldType(fieldSchema) === 'string';
            return (
              <ElicitationField
                key={key}
                name={key}
                schema={fieldSchema}
                value={values[key]}
                onChange={handleChange}
                required={requiredFields.has(key)}
                disabled={disabled}
                onInferContext={isStringField ? handleInferContext : undefined}
                inferring={inferringField === key}
              />
            );
          })}
        </div>
      )}

      <div style={styles.elicitActions}>
        {disabled ? (
          <span style={styles.elicitStatusLabel}>{actionLabel}</span>
        ) : (
          <>
            <button onClick={handleSubmit} style={styles.elicitSubmit}>
              {isApproval ? l10n.t('Approve') : l10n.t('Submit')}
            </button>
            <button onClick={handleDecline} style={styles.elicitDecline}>
              {l10n.t('Decline')}
            </button>
          </>
        )}
      </div>
    </div>
  );
}

/** Option displayed in a tool-selection elicitation card. */
interface ToolSelectionOption {
  value: string;
  label: string;
  description?: string;
}

/** Extracts tool-selection options from the elicitation schema's `selection` field. */
function getToolSelectionOptions(schema: ElicitationSchema): ToolSelectionOption[] {
  const selectionField = schema.properties?.selection;
  if (!selectionField) {
    return [];
  }
  const options = (selectionField.oneOf ?? selectionField.anyOf) as
    | { const: string; title?: string; description?: string }[]
    | undefined;
  if (!Array.isArray(options)) {
    return [];
  }
  return options.map((o) => ({
    value: o.const,
    label: o.title ?? o.const,
    description: o.description,
  }));
}

/** Button-style elicitation card for selecting one option from a list. */
function ToolSelectionCard({
  requestId,
  message,
  schema,
  status,
  selectedLabel,
  onRespond,
}: {
  requestId: string;
  message: string;
  schema: ElicitationSchema;
  status: 'pending' | 'submitted';
  selectedLabel?: string;
  onRespond: (requestId: string, action: 'accept' | 'decline' | 'cancel', label?: string) => void;
}) {
  const options = getToolSelectionOptions(schema);
  const disabled = status === 'submitted';

  const handleSelect = useCallback(
    (option: ToolSelectionOption) => {
      if (disabled) {
        return;
      }
      vscode.postMessage({
        type: 'elicitationResponse',
        requestId,
        action: 'accept',
        content: { selection: option.value },
      });
      onRespond(requestId, 'accept', option.label);
    },
    [requestId, disabled, onRespond]
  );

  const handleDismiss = useCallback(() => {
    vscode.postMessage({
      type: 'elicitationResponse',
      requestId,
      action: 'cancel',
    });
    onRespond(requestId, 'cancel');
  }, [requestId, onRespond]);

  return (
    <div style={styles.elicitCard}>
      <div style={styles.elicitHeader}>
        <span
          className={`codicon ${disabled ? 'codicon-check' : 'codicon-split-horizontal'}`}
          style={{ fontSize: 14, flexShrink: 0 }}
        />
        <span style={styles.elicitTitle}>{l10n.t('Tool selection')}</span>
        {!disabled && (
          <button onClick={handleDismiss} style={styles.elicitDismiss} title={l10n.t('Dismiss')}>
            <span className="codicon codicon-close" />
          </button>
        )}
      </div>

      <div style={styles.elicitMessage}>{message}</div>

      <div style={styles.toolSelectionGrid}>
        {disabled && selectedLabel ? (
          <div style={styles.toolSelectionSelected}>
            <span className="codicon codicon-check" style={{ fontSize: 12, flexShrink: 0 }} />
            <span>{selectedLabel}</span>
          </div>
        ) : (
          options.map((option) => (
            <button
              key={option.value}
              onClick={() => handleSelect(option)}
              disabled={disabled}
              style={styles.toolSelectionButton}
            >
              <span style={styles.toolSelectionLabel}>{option.label}</span>
              {option.description && (
                <span style={styles.toolSelectionDesc}>{option.description}</span>
              )}
            </button>
          ))
        )}
      </div>
    </div>
  );
}

/** Animated thinking indicator shown while the assistant is processing. */
const THINKING_LABELS = [
  // Formal / business-friendly alternatives
  'Analyzing',
  'Assessing',
  'Evaluating',
  'Investigating',
  'Reviewing',
  'Formulating',
  'Designing',
  'Strategizing',
  'Planning',
  'Developing',
  'Refining',
  'Optimizing',
  'Validating',
  'Verifying',
  'Documenting',
  'Preparing',
  'Coordinating',
  'Modeling',
  'Prototyping',
  'Architecting',
  'Drafting',
  'Synthesizing',
  'Calibrating',
  'Standardizing',
  'Authoring',
  'Composing',
  'Constructing',
  'Estimating',
  'Prioritizing',
  'Confirming',
];

function ThinkingIndicator() {
  const label = useMemo(
    () => THINKING_LABELS[Math.floor(Math.random() * THINKING_LABELS.length)],
    []
  );
  return (
    <div style={styles.thinking}>
      <span
        className="codicon codicon-loading codicon-modifier-spin"
        style={{ fontSize: 14, opacity: 0.5, marginRight: 6 }}
      />
      <span style={styles.thinkingLabel}>{label}</span>
    </div>
  );
}

/** Collapsible block showing the assistant's thinking/reasoning process. Auto-collapses on completion. */
function ThinkingBlockEntry({
  content,
  status,
  startedAt,
  endedAt,
}: {
  content: string;
  status: 'streaming' | 'done';
  startedAt?: number;
  endedAt?: number;
}) {
  const [expanded, setExpanded] = useState(true);
  const prevStatusRef = useRef(status);
  const contentRef = useRef<HTMLDivElement>(null);
  const streamingLabel = useMemo(
    () => THINKING_LABELS[Math.floor(Math.random() * THINKING_LABELS.length)],
    []
  );

  useEffect(() => {
    if (prevStatusRef.current === 'streaming' && status === 'done') {
      setExpanded(false);
    }
    prevStatusRef.current = status;
  }, [status]);

  // Auto-scroll to bottom as new thinking content streams in
  useEffect(() => {
    if (status === 'streaming' && contentRef.current) {
      contentRef.current.scrollTop = contentRef.current.scrollHeight;
    }
  }, [content, status]);

  const isStreaming = status === 'streaming';

  // Split accumulated text into per-chunk lines for the timeline.
  // Non-empty lines become individual bullets; any in-progress partial
  // line (no trailing \n) is kept as the last item while streaming.
  const rawLines = content.split('\n');
  const displayLines: string[] = [];
  for (let i = 0; i < rawLines.length; i++) {
    const trimmed = rawLines[i].trim();
    if (trimmed.length > 0) {
      displayLines.push(trimmed);
    } else if (i === rawLines.length - 1 && isStreaming && displayLines.length > 0) {
      // trailing partial empty — cursor goes on the last real line, nothing to add
    }
  }
  if (displayLines.length === 0) {
    displayLines.push('');
  }

  return (
    <div style={styles.thinkingBlock}>
      <div style={styles.thinkingBlockHeader} onClick={() => setExpanded((e) => !e)}>
        {isStreaming ? (
          <span
            className="codicon codicon-loading codicon-modifier-spin"
            style={{ marginRight: 6, fontSize: 14, opacity: 0.6 }}
          />
        ) : (
          <span
            className="codicon codicon-lightbulb"
            style={{ marginRight: 6, fontSize: 14, opacity: 0.6 }}
          />
        )}
        <span style={styles.thinkingBlockLabel}>
          {isStreaming ? `${streamingLabel}…` : l10n.t('Thought process')}
        </span>
        {startedAt != null && (
          <span style={styles.thinkingBlockDuration}>
            🕐 <LiveDuration startedAt={startedAt} endedAt={endedAt} />
          </span>
        )}
        <span
          className={`codicon ${expanded ? 'codicon-chevron-up' : 'codicon-chevron-down'}`}
          style={{
            marginLeft: startedAt == null ? 'auto' : undefined,
            opacity: 0.6,
            flexShrink: 0,
          }}
        />
      </div>
      {expanded && (
        <div ref={contentRef} style={styles.thinkingBlockContent}>
          {displayLines.map((line, idx) => {
            const isLast = idx === displayLines.length - 1;
            return (
              <div key={idx} style={styles.thinkingTimelineItem}>
                <div style={styles.thinkingTimelineLeft}>
                  <div
                    style={{
                      ...styles.thinkingTimelineDot,
                      ...(isLast && isStreaming ? styles.thinkingTimelineDotActive : {}),
                    }}
                  />
                  {!isLast && <div style={styles.thinkingTimelineLine} />}
                </div>
                <div style={{ ...styles.thinkingTimelineText, paddingBottom: isLast ? 4 : 10 }}>
                  {line}
                  {isLast && isStreaming && <span style={styles.thinkingCursor} />}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

// --- Model switcher ---

interface ModelOption {
  id: string;
  label: string;
}

/** Static fallback shown before IH models are fetched, and permanent non-IH options. */
const IH_PLACEHOLDER: ModelOption = { id: 'integration-hub', label: 'Integration Hub' };
const STATIC_MODELS: ModelOption[] = [
  { id: 'claude-sonnet-4-20250514', label: 'Claude Sonnet 4' },
  { id: 'claude-haiku-3-5-20241022', label: 'Claude Haiku 3.5' },
];

/** Ask / Agent mode toggle — sits left of the model switcher in the input toolbar. */
function ModeToggle({
  mode,
  onChange,
}: {
  mode: 'ask' | 'agent';
  onChange: (mode: 'ask' | 'agent') => void;
}) {
  return (
    <div style={styles.modeToggle}>
      <button
        style={{
          ...styles.modeToggleBtn,
          ...(mode === 'ask' ? styles.modeToggleBtnActive : {}),
        }}
        onClick={() => onChange('ask')}
        title={l10n.t('Ask Mode — Q&A only, no tools or workflow')}
      >
        <span
          className="codicon codicon-comment-discussion"
          style={{ fontSize: 11, marginRight: 4 }}
        />
        {l10n.t('Ask')}
      </button>
      <button
        style={{
          ...styles.modeToggleBtn,
          ...(mode === 'agent' ? styles.modeToggleBtnActive : {}),
        }}
        onClick={() => onChange('agent')}
        title={l10n.t('Agent Mode — full tool loop and workflow orchestration')}
      >
        <span className="codicon codicon-tools" style={{ fontSize: 11, marginRight: 4 }} />
        {l10n.t('Agent')}
      </button>
    </div>
  );
}

function ModelSwitcher({
  value,
  ihModels,
  onChange,
}: {
  value: string;
  ihModels: ModelOption[];
  onChange: (id: string) => void;
}) {
  const options: ModelOption[] =
    ihModels.length > 0 ? ihModels : [IH_PLACEHOLDER, ...STATIC_MODELS];

  const [open, setOpen] = useState(false);
  const wrapperRef = useRef<HTMLDivElement>(null);

  // Keyboard navigation state for accessibility (ArrowUp/Down, Enter/Space, Escape)
  const [focusedIdx, setFocusedIdx] = useState(-1);
  const optionRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const selectedLabel = options.find((m) => m.id === value)?.label ?? value;

  // Close on outside click
  useEffect(() => {
    if (!open) return;
    const handler = (e: MouseEvent) => {
      if (wrapperRef.current && !wrapperRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [open]);

  // Manage focus when dropdown opens and handle keyboard navigation.
  useEffect(() => {
    if (!open) {
      setFocusedIdx(-1);
      return;
    }
    if (focusedIdx === -1) {
      const idx = Math.max(0, options.findIndex((m) => m.id === value));
      setFocusedIdx(idx === -1 ? 0 : idx);
    }
  }, [open]);

  useEffect(() => {
    if (focusedIdx >= 0 && optionRefs.current[focusedIdx]) {
      optionRefs.current[focusedIdx]?.focus();
    }
  }, [focusedIdx]);

  const handleWrapperKeyDown = (e: KeyboardEvent) => {
    if (!open) {
      if (e.key === 'ArrowDown' || e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        setOpen(true);
        const idx = Math.max(0, options.findIndex((m) => m.id === value));
        setFocusedIdx(idx === -1 ? 0 : idx);
      }
      return;
    }
    switch (e.key) {
      case 'ArrowDown':
        e.preventDefault();
        setFocusedIdx((i) => Math.min(i + 1, options.length - 1));
        break;
      case 'ArrowUp':
        e.preventDefault();
        setFocusedIdx((i) => Math.max(i - 1, 0));
        break;
      case 'Enter':
      case ' ':
        e.preventDefault();
        if (focusedIdx >= 0 && focusedIdx < options.length) {
          onChange(options[focusedIdx].id);
          setOpen(false);
          setFocusedIdx(-1);
        }
        break;
      case 'Escape':
        e.preventDefault();
        setOpen(false);
        setFocusedIdx(-1);
        break;
      default:
        break;
    }
  };

  return (
    <div ref={wrapperRef} style={{ position: 'relative', display: 'inline-flex' }} tabIndex={0} onKeyDown={handleWrapperKeyDown}>
      {/* Trigger button */}
      <button
        onClick={() => setOpen((v) => !v)}
        style={styles.modelTrigger}
        title={l10n.t('Select model')}
      >
        <span className="codicon codicon-hubot" style={{ fontSize: 12, opacity: 0.7 }} />
        <span style={styles.modelTriggerLabel}>{selectedLabel}</span>
        <span
          className={`codicon codicon-chevron-${open ? 'up' : 'down'}`}
          style={{ fontSize: 10, opacity: 0.6 }}
        />
      </button>

      {/* Dropdown panel */}
      {open && (
        <div style={styles.modelDropdown}>
          {options.map((m, idx) => (
            <button
              key={m.id}
              ref={(el) => { optionRefs.current[idx] = el; }}
              style={{
                ...styles.modelDropdownItem,
                ...(m.id === value ? styles.modelDropdownItemActive : {}),
              }}
              onClick={() => { onChange(m.id); setOpen(false); setFocusedIdx(-1); }}
            >
              <span style={{ flex: 1, textAlign: 'left', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{m.label}</span>
              {m.id === value && (
                <span className="codicon codicon-check" style={{ fontSize: 12, color: 'var(--brand-teal)' }} />
              )}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

// --- Main App ---

interface LegacyPersistedState {
  entries?: ChatEntry[];
  entryCounter?: number;
}

/** Loads persisted chat state from the webview state API, migrating legacy single-session format. */
function loadPersistedState(): PersistedState | undefined {
  const raw = vscode.getState<PersistedState & LegacyPersistedState>();
  if (!raw) {
    return undefined;
  }
  if (raw.tabs?.length) {
    return {
      tabs: raw.tabs,
      activeSessionId: raw.activeSessionId ?? null,
      entryCounter: raw.entryCounter ?? 0,
    };
  }
  if (Array.isArray(raw.entries) && raw.entries.length > 0) {
    return {
      tabs: [{ id: 'legacy', name: 'Chat', entries: raw.entries }],
      activeSessionId: 'legacy',
      entryCounter: raw.entryCounter ?? 0,
    };
  }
  return undefined;
}

export function App() {
  const persisted = useRef(loadPersistedState());

  const [tabs, setTabs] = useState<SessionTab[]>(() => persisted.current?.tabs ?? []);
  const [activeSessionId, setActiveSessionId] = useState<string | null>(
    () => persisted.current?.activeSessionId ?? null
  );
  const [input, setInput] = useState('');
  const [streaming, setStreaming] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [selectedModel, setSelectedModel] = useState(IH_PLACEHOLDER.id);
  const [ihModels, setIhModels] = useState<ModelOption[]>([]);
  const [chatMode, setChatMode] = useState<'ask' | 'agent'>('agent');
  const [activeClientName, setActiveClientName] = useState<string | null>(null);
  const [authRequired, setAuthRequired] = useState(false);
  // ── File attachment state ───────────────────────────────────────────────────
  /** Small text file attached by the user via the "+" button. Cleared after send. */
  const [attachment, setAttachment] = useState<{
    filename: string;
    contentType: string;
    content: string;
  } | null>(null);
  /** True while the extension host is uploading the attachment to S3. */
  const [attachmentUploading, setAttachmentUploading] = useState(false);
  /** Validation error shown when an unsupported file type is selected. */
  const [attachmentError, setAttachmentError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  // ───────────────────────────────────────────────────────────────────────────
  // ── Idle session state ──────────────────────────────────────────────────────
  const [idleModalVisible, setIdleModalVisible] = useState(false);
  const [idleCountdown, setIdleCountdown] = useState(IDLE_COUNTDOWN_SECONDS);
  // Ref that always mirrors idleModalVisible so event-listener callbacks
  // (which close over the ref, not state) can read the live value without
  // needing to be re-registered on every render.
  const idleModalVisibleRef = useRef(false);
  const idleTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const countdownIntervalRef = useRef<ReturnType<typeof setInterval> | undefined>(undefined);
  // ───────────────────────────────────────────────────────────────────────────
  const [thinking, setThinking] = useState(false);
  const [thinkingSubLabel, setThinkingSubLabel] = useState('Processing...');
  const bottomRef = useRef<HTMLDivElement>(null);
  const [pptGeneratingChatId, setPptGeneratingChatId] = useState<string | null>(null);
  const messagesRef = useRef<HTMLDivElement>(null);
  const userScrolledUpRef = useRef(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const [isInputFocused, setIsInputFocused] = useState(false);
  const entryIdRef = useRef(persisted.current?.entryCounter ?? 0);
  const nextEntryId = useCallback(() => `entry-${entryIdRef.current++}`, []);

  // Always-current refs used by the flush-on-hide effect below.
  // These mirror their state counterparts so the event listener doesn't need
  // to be re-registered on every render.
  const tabsRef = useRef(tabs);
  const activeSessionIdRef = useRef(activeSessionId);
  useEffect(() => {
    tabsRef.current = tabs;
  });
  useEffect(() => {
    activeSessionIdRef.current = activeSessionId;
  });

  const streamingSessionRef = useRef<string | null>(null);
  // Set to true during silent/background turns (e.g. sign-in) so the THINKING
  // header is suppressed — output streams directly as assistant text.
  const suppressThinkingRef = useRef(false);
  // ID of the single thinking entry that accumulates all execution-step labels.
  // Set on first stepStarted, cleared when execution finishes (Complete lifecycle or error).
  const executionThinkingIdRef = useRef<string | null>(null);

  const activeTab = tabs.find((t) => t.id === activeSessionId);
  const entries = activeTab?.entries ?? [];

  const updateSessionEntries = useCallback(
    (sessionId: string, updater: (prev: ChatEntry[]) => ChatEntry[]) => {
      setTabs((prev) =>
        prev.map((tab) => (tab.id === sessionId ? { ...tab, entries: updater(tab.entries) } : tab))
      );
    },
    []
  );

  // ── Idle session helpers ────────────────────────────────────────────────────

  /** Shows the warning modal and keeps the ref in sync. */
  const showIdleModal = useCallback(() => {
    idleModalVisibleRef.current = true;
    setIdleModalVisible(true);
  }, []);

  /** Hides the warning modal and keeps the ref in sync. */
  const hideIdleModal = useCallback(() => {
    idleModalVisibleRef.current = false;
    setIdleModalVisible(false);
  }, []);

  /**
   * Resets (or starts) the idle timer.
   *
   * Only stable refs and module-level constants are used here so this
   * callback never needs to be recreated, and event listeners don't need
   * to be re-attached after every render.
   */
  const resetIdleTimer = useCallback(() => {
    clearTimeout(idleTimerRef.current);
    clearInterval(countdownIntervalRef.current);
    hideIdleModal();
    setIdleCountdown(IDLE_COUNTDOWN_SECONDS);

    idleTimerRef.current = setTimeout(() => {
      showIdleModal();
      let remaining = IDLE_COUNTDOWN_SECONDS;
      countdownIntervalRef.current = setInterval(() => {
        remaining -= 1;
        setIdleCountdown(remaining);
        if (remaining <= 0) {
          clearInterval(countdownIntervalRef.current);
          // Auto sign-out: hide modal then notify host.
          idleModalVisibleRef.current = false;
          setIdleModalVisible(false);
          vscode.postMessage({ type: 'idleSignOut' });
        }
      }, 1000);
    }, IDLE_WARNING_MS);
  }, [hideIdleModal, showIdleModal]);

  const handleStaySignedIn = useCallback(() => {
    // Dismiss the modal and restart the timer immediately (optimistic).
    // The host will confirm with `sessionRefreshed` which calls resetIdleTimer again.
    resetIdleTimer();
    vscode.postMessage({ type: 'refreshSession' });
  }, [resetIdleTimer]);

  const handleIdleSignOut = useCallback(() => {
    clearTimeout(idleTimerRef.current);
    clearInterval(countdownIntervalRef.current);
    hideIdleModal();
    vscode.postMessage({ type: 'idleSignOut' });
  }, [hideIdleModal]);

  // Idle session manager — activates once authenticated, torn down on sign-out.
  useEffect(() => {
    if (authRequired) {
      // Signed out: clean up any running timers.
      clearTimeout(idleTimerRef.current);
      clearInterval(countdownIntervalRef.current);
      hideIdleModal();
      return;
    }

    // User is authenticated: start the idle clock.
    resetIdleTimer();

    /**
     * KEY FIX — modal freeze:
     * Activity events only reset the timer when the modal is NOT visible.
     * idleModalVisibleRef.current is always current (it's a ref, not closed-over state),
     * so this guard works correctly even though the listener is registered once.
     */
    const handleActivity = () => {
      if (!idleModalVisibleRef.current) {
        resetIdleTimer();
      }
    };

    document.addEventListener('mousemove', handleActivity);
    document.addEventListener('keydown', handleActivity);
    document.addEventListener('mousedown', handleActivity);
    document.addEventListener('touchstart', handleActivity);

    return () => {
      clearTimeout(idleTimerRef.current);
      clearInterval(countdownIntervalRef.current);
      document.removeEventListener('mousemove', handleActivity);
      document.removeEventListener('keydown', handleActivity);
      document.removeEventListener('mousedown', handleActivity);
      document.removeEventListener('touchstart', handleActivity);
    };
  }, [authRequired, resetIdleTimer, hideIdleModal]);

  // ───────────────────────────────────────────────────────────────────────────

  useEffect(() => {
    const timer = setTimeout(() => {
      vscode.setState<PersistedState>({
        tabs,
        activeSessionId,
        entryCounter: entryIdRef.current,
      });
    }, 500);
    return () => clearTimeout(timer);
  }, [tabs, activeSessionId]);

  // Flush state synchronously whenever the webview is hidden or unloaded so
  // history is never lost when the panel is destroyed within the debounce window.
  useEffect(() => {
    const flush = () => {
      vscode.setState<PersistedState>({
        tabs: tabsRef.current,
        activeSessionId: activeSessionIdRef.current,
        entryCounter: entryIdRef.current,
      });
    };
    document.addEventListener('visibilitychange', flush);
    window.addEventListener('pagehide', flush);
    return () => {
      document.removeEventListener('visibilitychange', flush);
      window.removeEventListener('pagehide', flush);
      // Also flush on component unmount
      flush();
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const handler = (event: MessageEvent) => {
      if (!isRecord(event.data) || typeof event.data.type !== 'string') {
        return;
      }
      const msg = event.data as IncomingMessage;
      const target = () => streamingSessionRef.current;

      switch (msg.type) {
        case 'sessionCreated':
          // Only add a new tab if this session ID isn't already in state.
          // handleWebviewReady re-sends sessionCreated for ALL existing sessions
          // when the view reconnects — without this guard we'd accumulate empty
          // duplicate tabs and eventually lose the persisted entries.
          setTabs((prev) =>
            prev.some((t) => t.id === msg.sessionId)
              ? prev
              : [...prev, { id: msg.sessionId, name: msg.name, entries: [] }]
          );
          setActiveSessionId(msg.sessionId);
          break;

        case 'sessionSwitched':
          setActiveSessionId(msg.sessionId);
          break;

        case 'sessionClosed': {
          setTabs((prev) => prev.filter((t) => t.id !== msg.sessionId));
          if (msg.newActiveSessionId) {
            setActiveSessionId(msg.newActiveSessionId);
          }
          break;
        }

        case 'init':
          setActiveSessionId(msg.sessionId);
          break;

        case 'persistState':
          if (msg.state !== undefined && msg.state !== null) {
            const current = vscode.getState() as Record<string, unknown> | undefined;
            vscode.setState({ ...(current ?? {}), ...(msg.state as Record<string, unknown>) });
          }
          break;

        case 'resumeTurn': {
          const sid = msg.snapshot.sessionId;
          streamingSessionRef.current = sid;
          suppressThinkingRef.current = msg.snapshot.suppressThinking ?? false;
          setStreaming(msg.snapshot.streaming);
          setThinking(
            msg.snapshot.streaming &&
              (msg.snapshot.thinkingText.trim().length > 0 ||
                msg.snapshot.assistantText.length === 0)
          );

          updateSessionEntries(sid, (prev) =>
            applyResumedTurnEntries(prev, msg.snapshot, nextEntryId)
          );
          break;
        }

        case 'thinking':
          // If streamingSessionRef was cleared by a prior messageDone (e.g. between
          // execution steps), restore it so isActiveStreaming becomes true and the
          // ThinkingIndicator / ThinkingBlockEntry are visible for this LLM call.
          if (!streamingSessionRef.current && activeSessionIdRef.current) {
            streamingSessionRef.current = activeSessionIdRef.current;
            setStreaming(true);
          }
          setThinking(true);
          // Do NOT override the sub-label here — journeyLifecycle events already
          // set context-appropriate labels ("Fetching from memory..." for Context
          // Gathering, "Analyzing..." for planning).
          break;

        case 'thinkingDelta': {
          // Use the streaming session if active; fall back to the active session so
          // thinking from execution-step LLM calls (which arrive after messageDone
          // has nulled streamingSessionRef) are still captured and displayed.
          const sid = target() ?? activeSessionIdRef.current;
          if (!sid) {
            break;
          }
          if (!streamingSessionRef.current) {
            streamingSessionRef.current = sid;
            setStreaming(true);
          }
          setThinking(false);
          updateSessionEntries(sid, (prev) => {
            // Fast path: last entry is still a streaming thinking block — append.
            const last = prev[prev.length - 1];
            if (last?.type === 'thinking' && last.status === 'streaming') {
              return [...prev.slice(0, -1), { ...last, content: last.content + msg.text }];
            }
            // Slow path: reasoning_content can arrive interleaved after content chunks.
            // Search backwards within the current turn only — stop at the user entry so we
            // never append to a thinking block that belongs to a previous turn.
            for (let i = prev.length - 1; i >= 0; i--) {
              const e = prev[i];
              if (e.type === 'user') {
                break;
              } // turn boundary — don't cross into prior turns
              if (e.type === 'thinking') {
                return [
                  ...prev.slice(0, i),
                  { ...e, content: e.content + msg.text },
                  ...prev.slice(i + 1),
                ];
              }
            }
            // No prior thinking block — insert one right after the last user entry so the
            // thinking block always appears at the top of the current turn's response,
            // even when reasoning tokens arrive late (after text/lifecycle events).
            const newThinkingEntry = {
              id: nextEntryId(),
              type: 'thinking' as const,
              content: msg.text,
              status: 'streaming' as const,
              startedAt: Date.now(),
            };
            const lastUserIdx = prev.reduceRight(
              (found, e, idx) => (found !== -1 ? found : e.type === 'user' ? idx : -1),
              -1
            );
            const insertAt = lastUserIdx === -1 ? prev.length : lastUserIdx + 1;
            return [...prev.slice(0, insertAt), newThinkingEntry, ...prev.slice(insertAt)];
          });
          break;
        }

        case 'textDelta': {
          // Same fallback as thinkingDelta — execution-step responses arrive after
          // messageDone has cleared streamingSessionRef.
          const sid = target() ?? activeSessionIdRef.current;
          if (!sid) {
            break;
          }
          if (!streamingSessionRef.current) {
            streamingSessionRef.current = sid;
            setStreaming(true);
          }
          setThinking(false);
          updateSessionEntries(sid, (prev) => {
            // Do NOT finalize thinking here — keep the thinking block visible and streaming
            // while the assistant response builds below it. finalizeAllEntries() on messageDone
            // will mark it done and auto-collapse once the full turn is complete.
            const last = prev[prev.length - 1];
            if (last?.type === 'assistant') {
              const appended = [
                ...prev.slice(0, -1),
                { ...last, content: last.content + msg.text },
              ];
              return scrubLatestAssistantEntry(appended);
            }
            return scrubLatestAssistantEntry([
              ...prev,
              { id: nextEntryId(), type: 'assistant', content: msg.text },
            ]);
          });
          break;
        }

        case 'toolStart': {
          // Same fallback — tool calls from execution-step LLM calls.
          const sid = target() ?? activeSessionIdRef.current;
          if (!sid) {
            break;
          }
          if (!streamingSessionRef.current) {
            streamingSessionRef.current = sid;
            setStreaming(true);
          }
          setThinking(false);
          setThinkingSubLabel('Processing...');
          updateSessionEntries(sid, (prev) => [
            ...finalizeThinkingEntries(prev),
            {
              id: nextEntryId(),
              type: 'tool',
              name: msg.name,
              status: 'pending',
            },
          ]);
          break;
        }

        case 'toolUse': {
          const sid = target();
          if (!sid) {
            break;
          }
          setThinking(false);
          updateSessionEntries(sid, (prev) =>
            patchOldestToolEntry(prev, msg.name, 'pending', {
              input: msg.input,
            })
          );
          break;
        }

        case 'toolRunning': {
          const sid = target();
          if (!sid) {
            break;
          }
          updateSessionEntries(sid, (prev) =>
            patchOldestToolEntry(prev, msg.name, 'pending', {
              status: 'running',
              startedAt: Date.now(),
            })
          );
          break;
        }

        case 'toolDone':
        case 'toolResult': {
          const sid = target();
          if (!sid) {
            break;
          }
          updateSessionEntries(sid, (prev) =>
            patchOldestToolEntry(prev, msg.name, 'running', {
              status: 'done',
              endedAt: Date.now(),
              ...(msg.type === 'toolResult' ? { result: msg.result } : {}),
            })
          );
          break;
        }

        case 'toolFailed': {
          const sid = target();
          if (!sid) {
            break;
          }
          updateSessionEntries(sid, (prev) =>
            patchOldestToolEntry(prev, msg.name, 'running', {
              status: 'failed',
              endedAt: Date.now(),
              result: msg.error,
            })
          );
          break;
        }

        case 'toolProgress': {
          const sid = target();
          if (!sid) {
            break;
          }
          updateSessionEntries(sid, (prev) =>
            patchOldestToolEntry(prev, msg.name, 'running', {
              progress: msg.progress,
              total: msg.total,
            })
          );
          break;
        }

        case 'messageDone': {
          const doneSid = target() ?? activeSessionIdRef.current;
          const execThinkId = executionThinkingIdRef.current;
          if (doneSid) {
            updateSessionEntries(doneSid, (prev) => {
              const finalized = finalizeAllEntries(prev);
              // If we're mid-execution, revert the execution thinking block back to
              // streaming so it stays open and accumulates the next step's content.
              if (execThinkId) {
                return finalized.map((e) =>
                  e.id === execThinkId && e.type === 'thinking'
                    ? { ...e, status: 'streaming' as const }
                    : e
                );
              }
              return scrubLatestAssistantEntry(finalized);
            });
          }
          setStreaming(false);
          setThinking(false);
          setStopping(false);
          setThinkingSubLabel('Processing...');
          streamingSessionRef.current = null;
          suppressThinkingRef.current = false;
          break;
        }

        case 'error': {
          const sid = target() ?? activeSessionIdRef.current;
          // Execution is over — let the thinking block finalize on next messageDone.
          executionThinkingIdRef.current = null;
          setStreaming(false);
          setThinking(false);
          setStopping(false);
          setThinkingSubLabel('Processing...');
          streamingSessionRef.current = null;
          suppressThinkingRef.current = false;
          if (sid) {
            updateSessionEntries(sid, (prev) => [
              ...prev,
              { id: nextEntryId(), type: 'error', message: msg.message },
            ]);
          }
          break;
        }

        case 'journeyAction': {
          const sid = target() ?? activeSessionIdRef.current;
          if (!sid) {
            break;
          }
          setStreaming(true);
          setThinking(true);
          streamingSessionRef.current = sid;
          // Skip journey action cards for adaptive agent lifecycle actions
          if (!ADAPTIVE_AGENT_JOURNEY_ACTIONS.has(msg.action)) {
            updateSessionEntries(sid, (prev) => {
              const base = { id: nextEntryId(), type: 'journeyAction' as const };
              const builder = JOURNEY_ACTION_BUILDERS[msg.action] ?? JOURNEY_ACTION_BUILDERS.add;
              const entry = builder(base, msg);
              return [...prev, entry];
            });
          }
          break;
        }

        case 'executionRunning': {
          // Sent on extension restart when a Temporal execution is still in progress.
          // Lock the chat input so the user cannot type until the execution ends.
          // Also finalize any stale streaming thinking block restored from disk so
          // new step events create a fresh block rather than appending to old content.
          const sid = target() ?? activeSessionIdRef.current;
          if (sid) {
            streamingSessionRef.current = sid;
            // Collapse the old thinking block (status: 'streaming' from before restart)
            // so the next stepStarted event creates a clean new one.
            executionThinkingIdRef.current = null;
            updateSessionEntries(sid, (prev) => finalizeThinkingEntries(prev));
          }
          setStreaming(true);
          break;
        }

        case 'elicitation': {
          const sid = target() ?? activeSessionIdRef.current;
          if (!sid) {
            break;
          }
          updateSessionEntries(sid, (prev) => [
            ...prev,
            {
              id: nextEntryId(),
              type: 'elicitation',
              requestId: msg.requestId,
              message: msg.message,
              schema: msg.schema,
              status: 'pending',
              ...(msg.variant ? { variant: msg.variant } : {}),
            },
          ]);
          break;
        }

        case 'model':
          setSelectedModel(msg.model);
          break;

        case 'clientName':
          setActiveClientName(msg.name);
          break;

        case 'adaptiveAgentNotification': {
          console.log('[ChatWebview] adaptiveAgentNotification received:', msg);
          const sid = streamingSessionRef.current ?? activeSessionIdRef.current;
          if (!sid) {
            console.log('[ChatWebview] No active session, skipping adaptive agent notification');
            break;
          }
          console.log('[ChatWebview] Adding adaptive agent notification to session:', sid);
          updateSessionEntries(sid, (prev) => [
            ...prev,
            {
              id: nextEntryId(),
              type: 'adaptiveAgentNotification',
              eventMessage: msg.eventMessage,
              workflowId: msg.workflowId,
              adaptiveAgentSteps: msg.adaptiveAgentSteps,
            },
          ]);
          break;
        }

        case 'adaptiveAgentConfigured': {
          // Integration Hub has already called ASL to create the agent.
          // Just show a notification to the user.
          console.log('[ChatWebview] adaptiveAgentConfigured received:', msg.agentName);
          // Could show a toast notification here if desired
          break;
        }

        case 'journeyLifecycle': {
          const sid = streamingSessionRef.current ?? activeSessionIdRef.current;
          if (!sid) {
            break;
          }
          // Map explicit backend eventStatus to live sub-labels.
          // 'Matching Agents' uses data.status to distinguish started vs completed.
          let nextSubLabel: string;
          if (msg.eventStatus === 'Matching Agents') {
            const dataStatus = typeof msg.data?.status === 'string' ? msg.data.status : '';
            if (dataStatus === 'completed') {
              const stepCount =
                typeof msg.data?.step_count === 'number' ? msg.data.step_count : null;
              nextSubLabel =
                stepCount !== null ? `Agents Matched (${stepCount} steps)` : 'Agents Matched';
            } else {
              nextSubLabel = 'Matching Agents...';
            }
          } else if (msg.eventStatus === 'Thinking') {
            const em = (msg.eventMessage ?? '').toLowerCase();
            nextSubLabel =
              em.includes('context gathering') || em.includes('context_gathering')
                ? 'Fetching from memory...'
                : 'Analyzing...';
          } else {
            const subLabelMap: Record<string, string> = {
              Planning: 'Generating plan...',
              'Awaiting Review': 'Reviewing...',
              'Plan Approved': 'Plan approved',
              Executing: 'Processing...',
              Complete: 'Done',
            };
            nextSubLabel = subLabelMap[msg.eventStatus] ?? 'Processing...';
          }
          setThinkingSubLabel(nextSubLabel);
          // Silent turns (sign-in, post-selection greeting) suppress the
          // journeyLifecycle THINKING card — it's the live status banner that
          // reads "THINKING / Fetching from memory..." and we don't want it
          // during background flows. Extended thinking (thinkingDelta) is
          // unaffected and will still produce the "Thought process" block.
          if (suppressThinkingRef.current) {
            break;
          }
          // Execution complete — clear the ref so the next messageDone fully
          // finalizes the accumulated thinking block and it auto-collapses.
          if (msg.eventStatus === 'Complete') {
            executionThinkingIdRef.current = null;
          }
          updateSessionEntries(sid, (prev) => {
            // Collapse consecutive journeyLifecycle entries into the latest one
            const last = prev[prev.length - 1];
            if (last?.type === 'journeyLifecycle') {
              return [
                ...prev.slice(0, -1),
                {
                  ...last,
                  eventStatus: msg.eventStatus,
                  eventMessage: msg.eventMessage,
                  data: msg.data,
                },
              ];
            }
            return [
              ...prev,
              {
                id: nextEntryId(),
                type: 'journeyLifecycle',
                eventStatus: msg.eventStatus,
                eventMessage: msg.eventMessage,
                data: msg.data,
              },
            ];
          });
          break;
        }

        case 'executionPayloadReady': {
          const sid = streamingSessionRef.current ?? activeSessionIdRef.current;
          if (!sid) {
            break;
          }
          updateSessionEntries(sid, (prev) =>
            scrubLatestAssistantEntry([
              ...prev,
              {
                id: nextEntryId(),
                type: 'executionPayloadReady',
                workflowId: msg.workflowId,
                executionPayload: msg.executionPayload,
              },
            ])
          );
          break;
        }


        case 'contextGathering': {
          const sid = streamingSessionRef.current ?? activeSessionIdRef.current;
          if (!sid) {
            break;
          }
          updateSessionEntries(sid, (prev) => {
            // Strip ALL JSON blocks (steps plan array, form object, etc.) from
            // the most recent assistant entry. Scan backwards because THINKING /
            // journeyLifecycle entries may have been appended after it.
            const entries = [...prev];
            const assistantIdx = entries.reduceRight(
              (found, e, i) => (found === -1 && e.type === 'assistant' ? i : found),
              -1
            );
            if (assistantIdx !== -1) {
              const assistantEntry = entries[assistantIdx];
              if (assistantEntry.type === 'assistant') {
                // Strip JSON blocks then remove any empty code-fence shells
                // (```json\n```) that stripJsonBlocks leaves when the only
                // content inside a fence was the JSON object it removed.
                const cleaned = stripJsonBlocks(assistantEntry.content)
                  .replace(/```(?:json)?\n?```/g, '')
                  .trim();
                if (cleaned) {
                  entries[assistantIdx] = { ...assistantEntry, content: cleaned };
                } else {
                  // Nothing left after stripping — remove the entry entirely
                  entries.splice(assistantIdx, 1);
                }
              }
            }
            return [
              ...entries,
              { id: nextEntryId(), type: 'contextGathering', fields: msg.fields, answered: false },
            ];
          });
          break;
        }

        case 'stepStarted': {
          // Update live activity label and restore streaming state.
          const stepLabel = msg.stepName
            ? `Executing Step ${msg.stepNumber}: ${msg.stepName}...`
            : `Executing Step ${msg.stepNumber}...`;
          setThinkingSubLabel(stepLabel);

          const sid = streamingSessionRef.current ?? activeSessionIdRef.current;
          if (sid) {
            if (!streamingSessionRef.current) {
              streamingSessionRef.current = sid;
              setStreaming(true);
            }

            const execId = executionThinkingIdRef.current;
            if (execId) {
              // Append to the single existing execution thinking block.
              updateSessionEntries(sid, (prev) =>
                prev.map((e) =>
                  e.id === execId && e.type === 'thinking'
                    ? { ...e, content: e.content + '\n' + stepLabel, status: 'streaming' as const }
                    : e
                )
              );
            } else {
              // First step of this execution — create the one persistent block.
              const newId = nextEntryId();
              executionThinkingIdRef.current = newId;
              updateSessionEntries(sid, (prev) => [
                ...finalizeThinkingEntries(prev),
                {
                  id: newId,
                  type: 'thinking' as const,
                  content: stepLabel,
                  status: 'streaming' as const,
                  startedAt: Date.now(),
                },
              ]);
            }
          }
          setThinking(true);
          break;
        }

        case 'dismissElicitations': {
          const sid = streamingSessionRef.current ?? activeSessionIdRef.current;
          if (!sid) {
            break;
          }
          updateSessionEntries(sid, (prev) =>
            prev.map((e) =>
              e.type === 'elicitation' && e.status === 'pending'
                ? { ...e, status: 'submitted' as const, submittedAction: 'cancel' as const }
                : e
            )
          );
          break;
        }

        case 'authRequired': {
          setAuthRequired(true);
          setIhModels([]);
          setSelectedModel(IH_PLACEHOLDER.id);
          break;
        }

        case 'sessionRefreshed': {
          // Host confirmed the token refresh — restart the idle clock.
          resetIdleTimer();
          break;
        }

        case 'pptGenerating': {
          // Host acknowledged the request — mark the contextGathering card as generating.
          const genChatId = typeof msg.chatId === 'string' ? msg.chatId : '';
          if (genChatId) {
            setPptGeneratingChatId(genChatId);
          }
          break;
        }

        case 'pptReady': {
          // BFF returned a pre-signed URL; clear generating state and add download card.
          setPptGeneratingChatId(null);
          const presignedUrl = typeof msg.presignedUrl === 'string' ? msg.presignedUrl : '';
          const chatId = typeof msg.chatId === 'string' ? msg.chatId : '';
          const pptSid =
            typeof chatId === 'string' && chatId ? chatId : (activeSessionIdRef.current ?? '');
          if (presignedUrl && pptSid) {
            updateSessionEntries(pptSid, (prev) => [
              ...prev,
              { id: nextEntryId(), type: 'pptReady' as const, presignedUrl, chatId },
            ]);
          }
          break;
        }

        case 'pptError': {
          const errMsg = typeof msg.message === 'string' ? msg.message : 'PPT generation failed.';
          const errSid = activeSessionIdRef.current ?? '';
          setPptGeneratingChatId(null);
          if (errSid) {
            updateSessionEntries(errSid, (prev) => [
              ...prev,
              { id: nextEntryId(), type: 'pptError' as const, message: errMsg },
            ]);
          }
          break;
        }

        case 'fileUploading': {
          setAttachmentUploading(true);
          break;
        }

        case 'fileUploadDone': {
          setAttachmentUploading(false);
          break;
        }

        case 'availableModels': {
          const fetchedModels = Array.isArray(msg.models)
            ? (msg.models as { id: string; label: string }[]).filter(
                (m) => m.id && m.id !== IH_PLACEHOLDER.id
              )
            : [];
          if (fetchedModels.length > 0) {
            setIhModels(fetchedModels);
            setAuthRequired(false);
            // Auto-select first IH model; keep current selection if it's still in the list.
            setSelectedModel((prev) =>
              fetchedModels.some((m) => m.id === prev) ? prev : fetchedModels[0].id
            );
          }
          break;
        }
      }
    };

    window.addEventListener('message', handler);
    vscode.postMessage({ type: 'ready' });
    return () => window.removeEventListener('message', handler);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nextEntryId, updateSessionEntries, resetIdleTimer]);

  useEffect(() => {
    if (!userScrolledUpRef.current) {
      bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [entries, thinking]);

  // Detect when the user manually scrolls up so we stop hijacking their scroll position.
  useEffect(() => {
    const el = messagesRef.current;
    if (!el) {
      return;
    }
    const handleScroll = () => {
      const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
      userScrolledUpRef.current = distanceFromBottom > 80;
    };
    el.addEventListener('scroll', handleScroll, { passive: true });
    return () => el.removeEventListener('scroll', handleScroll);
  }, []);

  const autoResize = useCallback(() => {
    const el = textareaRef.current;
    if (!el) {
      return;
    }
    el.style.height = 'auto';
    el.style.height = Math.min(el.scrollHeight, MAX_TEXTAREA_HEIGHT) + 'px';
  }, []);

  useEffect(autoResize, [input, autoResize]);

  const isActiveStreaming = streamingSessionRef.current === activeSessionId;

  const handleStop = useCallback(() => {
    if (stopping) {
      return;
    }
    setStopping(true);
    vscode.postMessage({ type: 'cancelTurn' });
  }, [stopping]);

  const handleSend = useCallback(
    (overrideText?: string) => {
      const text = overrideText ?? input.trim();
      const att = overrideText ? undefined : attachment;
      if ((!text && !att) || streaming || attachmentUploading) {
        return;
      }
      // New prompt — snap back to bottom.
      userScrolledUpRef.current = false;
      bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
      if (activeSessionId) {
        streamingSessionRef.current = activeSessionId;
        updateSessionEntries(activeSessionId, (prev) => [
          ...prev.map((e) =>
            e.type === 'contextGathering' && !e.answered ? { ...e, answered: true } : e
          ),
          { id: nextEntryId(), type: 'user', content: text, attachmentFilename: att?.filename },
        ]);
      }
      setInput('');
      setAttachment(null);
      setStreaming(true);
      setThinking(true);
      vscode.postMessage({
        type: 'sendPrompt',
        text,
        model: selectedModel,
        mode: chatMode,
        attachment: att ?? undefined,
      });
    },
    [
      input,
      attachment,
      attachmentUploading,
      streaming,
      activeSessionId,
      nextEntryId,
      updateSessionEntries,
    ]
  );

  const handleKeyDown = useCallback(
    (e: KeyboardEvent<HTMLTextAreaElement>) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        handleSend();
      }
    },
    [handleSend]
  );

  const handleElicitationRespond = useCallback(
    (
      requestId: string,
      action: 'accept' | 'decline' | 'cancel',
      content?: Record<string, ElicitationFieldValue>
    ) => {
      const sid = streamingSessionRef.current ?? activeSessionId;
      if (!sid) {
        return;
      }
      updateSessionEntries(sid, (prev) =>
        prev.map((e) =>
          e.type === 'elicitation' && e.requestId === requestId
            ? {
                ...e,
                status: 'submitted' as const,
                submittedAction: action,
                ...(content ? { submittedContent: content } : {}),
              }
            : e
        )
      );
    },
    [activeSessionId, updateSessionEntries]
  );

  const handleToolSelectionRespond = useCallback(
    (requestId: string, action: 'accept' | 'decline' | 'cancel', label?: string) => {
      const sid = streamingSessionRef.current ?? activeSessionId;
      if (!sid) {
        return;
      }
      updateSessionEntries(sid, (prev) =>
        prev.map((e) => {
          if (e.type !== 'elicitation' || e.requestId !== requestId) {
            return e;
          }
          return {
            ...e,
            status: 'submitted' as const,
            submittedAction: action,
            ...(label ? { selectedLabel: label } : {}),
          };
        })
      );
    },
    [activeSessionId, updateSessionEntries]
  );

  // Memoised entry render list — only recomputed when entries/chatMode/streaming/labels change.
  // Avoids re-running groupConsecutiveTools (O(n)) on every unrelated state update.
  const renderedEntries = useMemo(() => {
    const lastLifecycleId = [...entries].reverse().find((e) => e.type === 'journeyLifecycle')?.id;
    const answeredLifecycleIds = new Set<string>();
    let pendingLifecycleId: string | null = null;
    for (const e of entries) {
      if (e.type === 'journeyLifecycle') {
        pendingLifecycleId = e.id;
      } else if (e.type === 'assistant' && pendingLifecycleId) {
        answeredLifecycleIds.add(pendingLifecycleId);
        pendingLifecycleId = null;
      }
    }
    return groupConsecutiveTools(entries).map((item) => {
      if (item.kind === 'group') {
        return <ToolGroup key={item.tools[0].id} tools={item.tools} />;
      }
      const entry = item.entry;
      if (
        chatMode === 'ask' &&
        (entry.type === 'journeyLifecycle' ||
          entry.type === 'executionPayloadReady' ||
          entry.type === 'contextGathering' ||
          entry.type === 'journeyAction' ||
          entry.type === 'tool')
      ) {
        return null;
      }
      if (entry.type === 'contextGathering') {
        return (
          <ContextGatheringCard
            key={entry.id}
            entry={entry}
            selectedModel={selectedModel}
            chatMode={chatMode}
            onSend={handleSend}
          />
        );
      }
      if (entry.type === 'journeyLifecycle') {
        const isAnswered = answeredLifecycleIds.has(entry.id);
        const isLast = entry.id === lastLifecycleId;
        const cardEntry =
          streaming && isLast ? { ...entry, eventMessage: thinkingSubLabel } : entry;
        return (
          <div
            key={entry.id}
            style={{
              overflow: 'hidden',
              maxHeight: isAnswered ? 0 : 80,
              opacity: isAnswered ? 0 : 1,
              transition: 'max-height 0.4s ease, opacity 0.3s ease',
              pointerEvents: isAnswered ? 'none' : 'auto',
            }}
          >
            <JourneyLifecycleCard entry={cardEntry} />
          </div>
        );
      }
      const renderer = ENTRY_RENDERERS[entry.type];
      if (renderer) {
        return renderer(entry);
      }
      if (entry.type === 'journeyAction') {
        const { id: _id, type: _type, ...cardProps } = entry;
        return <JourneyActionCard key={entry.id} {...(cardProps as JourneyActionCardProps)} />;
      }
      if (entry.type === 'elicitation') {
        if (entry.variant === 'buttons') {
          return (
            <ToolSelectionCard
              key={entry.id}
              requestId={entry.requestId}
              message={entry.message}
              schema={entry.schema}
              status={entry.status}
              selectedLabel={entry.selectedLabel}
              onRespond={handleToolSelectionRespond}
            />
          );
        }
        return (
          <ElicitationForm
            key={entry.id}
            requestId={entry.requestId}
            message={entry.message}
            schema={entry.schema}
            status={entry.status}
            submittedAction={entry.submittedAction}
            submittedContent={entry.submittedContent}
            onRespond={handleElicitationRespond}
          />
        );
      }
      return null;
    });
  }, [
    entries,
    chatMode,
    selectedModel,
    streaming,
    thinkingSubLabel,
    handleToolSelectionRespond,
    handleElicitationRespond,
  ]);

  return (
    <div style={styles.container}>
      <style>{globalCSS}</style>

      {authRequired ? (
        <div className="lock-screen">
          {/* Inter font stack is specified in CSS; remote font loads are blocked by the VS Code webview CSP. */}

          {/* ── Top header bar: Accenture logo + REINVENTION.AI ── */}
          <div className="lock-header">
            {/* Accenture purple > chevron — exact Canvas brand path */}
            <svg className="lock-header-chevron" width="16" height="20" viewBox="0 0 27 31" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
              <path d="M1 20.7374L15.4253 15.3514L1 9.81148V2.27109L25.7072 12.2737V18.4291L1 28.4316V20.7374Z" fill="#A100FF"/>
            </svg>
            <span className="lock-header-divider" />
            <span className="lock-header-logo-icon">
              {/* Orbit icon — exact Canvas SVG structure, viewBox cropped from full 264×30 logo */}
              <svg width="27" height="27" viewBox="60 2 25 25" fill="none" xmlns="http://www.w3.org/2000/svg">
                <defs>
                  <linearGradient id="orbit-ring" x1="60.6271" y1="15.9378" x2="84.7869" y2="10.4011" gradientUnits="userSpaceOnUse">
                    <stop stopColor="#46AFB8"/>
                    <stop offset="1" stopColor="#D9A439"/>
                  </linearGradient>
                  <linearGradient id="orbit-center" x1="68.1767" y1="17.9511" x2="78.2433" y2="12.9178" gradientUnits="userSpaceOnUse">
                    <stop stopColor="#46AFB8"/>
                    <stop offset="1" stopColor="#D9A439"/>
                  </linearGradient>
                </defs>
                {/* Element 1: outer segmented ring — 4 filled donut-arc subpaths, gaps at cardinal axes */}
                <path fill="url(#orbit-ring)" d="
                  M84.762 15.955 A12.1 12.1 0 0 1 73.762 26.955 L73.640 25.559 A10.7 10.7 0 0 0 83.366 15.833 Z
                  M71.652 26.954 A12.1 12.1 0 0 1 60.653 15.954 L62.048 15.833 A10.7 10.7 0 0 0 71.775 25.559 Z
                  M60.653 13.846 A12.1 12.1 0 0 1 71.652 2.846 L71.775 4.241 A10.7 10.7 0 0 0 62.048 13.967 Z
                  M73.762 2.846 A12.1 12.1 0 0 1 84.762 13.845 L83.366 13.967 A10.7 10.7 0 0 0 73.640 4.241 Z"/>
                {/* Element 2: center dot + inner ring — evenodd compound: ring (r5.2) + hole (r4.2) + dot (r3.0) */}
                <path fill="url(#orbit-center)" fillRule="evenodd" d="
                  M77.907 14.9 A5.2 5.2 0 1 0 67.507 14.9 A5.2 5.2 0 1 0 77.907 14.9 Z
                  M76.907 14.9 A4.2 4.2 0 1 0 68.507 14.9 A4.2 4.2 0 1 0 76.907 14.9 Z
                  M75.707 14.9 A3.0 3.0 0 1 0 69.707 14.9 A3.0 3.0 0 1 0 75.707 14.9 Z"/>
              </svg>
            </span>
            <span className="lock-header-brand"><strong>RE</strong>INVENTION.AI</span>
          </div>

          {/* ── Main: branding left + card right ── */}
          <div className="lock-main">
            {/* Content group — branding + card wrapped together so glow stays bounded */}
            <div className="lock-content-group">
            {/* Left branding */}
            <div className="lock-branding">
              <div className="lock-badge-wrap">
                <div className="lock-badge">{l10n.t('AI-DRIVEN')}</div>
                {/* Exact Canvas sparkle stars — two 4-pointed diamond shapes */}
                <span className="lock-sparkle" aria-hidden="true">
                  <svg width="20" height="20" viewBox="0 0 32 32" fill="none" xmlns="http://www.w3.org/2000/svg">
                    {/* Small star — bottom-left of viewBox */}
                    <path d="M8.66602 17.3332L9.71196 19.4251C10.0659 20.133 10.2429 20.487 10.4794 20.7938C10.6892 21.066 10.9332 21.31 11.2054 21.5198C11.5122 21.7562 11.8662 21.9332 12.5741 22.2872L14.666 23.3332L12.5741 24.3791C11.8662 24.7331 11.5122 24.9101 11.2054 25.1465C10.9332 25.3564 10.6892 25.6004 10.4794 25.8726C10.2429 26.1793 10.0659 26.5333 9.71196 27.2413L8.66602 29.3332L7.62007 27.2413C7.26609 26.5333 7.08909 26.1793 6.85264 25.8726C6.64283 25.6004 6.39881 25.3564 6.12661 25.1465C5.81986 24.9101 5.46588 24.7331 4.7579 24.3791L2.66602 23.3332L4.7579 22.2872C5.46588 21.9332 5.81986 21.7562 6.12661 21.5198C6.39881 21.31 6.64283 21.066 6.85264 20.7938C7.08909 20.487 7.26609 20.133 7.62007 19.4251Z" fill="#D9A439"/>
                    {/* Large star — top-right of viewBox */}
                    <path d="M19.9993 2.6665L21.5708 6.7524C21.9469 7.73004 22.1349 8.21885 22.4272 8.63003C22.6864 8.99444 23.0047 9.31283 23.3692 9.57195C23.7803 9.86432 24.2692 10.0523 25.2468 10.4283L29.3327 11.9998L25.2468 13.5713C24.2692 13.9473 23.7803 14.1354 23.3692 14.4277C23.0047 14.6868 22.6864 15.0052 22.4272 15.3696C22.1349 15.7808 21.9469 16.2696 21.5708 17.2473L19.9994 21.3332L18.4279 17.2473C18.0518 16.2696 17.8638 15.7808 17.5715 15.3696C17.3123 15.0052 16.994 14.6868 16.6295 14.4277C16.2184 14.1354 15.7295 13.9473 14.7519 13.5713L10.666 11.9998L14.7519 10.4283C15.7295 10.0523 16.2184 9.86432 16.6295 9.57195C16.994 9.31283 17.3123 8.99444 17.5715 8.63003C17.8638 8.21885 18.0518 7.73004 18.4279 6.75239Z" fill="#D9A439"/>
                  </svg>
                </span>
              </div>
              <div className="lock-wordmark">{l10n.t('Reinvention')}</div>
              <div className="lock-tagline">{l10n.t('Reinvent Smarter with AI')}</div>
            </div>

            {/* Right card */}
            <div className="lock-card-wrapper">
              <div className="lock-card-glow" />
              <div className="lock-card-border">
                <div className="lock-card">
                  <div className="lock-card-title">{l10n.t('Get Started with AI')}</div>
                  <button
                    className="lock-sign-in-btn"
                    onClick={() => vscode.postMessage({ type: 'requestIhModels' })}
                  >
                    <span className="codicon codicon-sign-in" />
                    {l10n.t('Sign In')}
                  </button>
                  <p className="lock-help">
                    {l10n.t('Having trouble signing in?')}{' '}
                    <a href="mailto:riai.demo.support@accenture.com?subject=Reinvention.ai%20support">
                      {l10n.t('Contact IT Support')}
                    </a>
                  </p>
                </div>
              </div>
            </div>
            </div>{/* /lock-content-group */}
          </div>{/* /lock-main */}

          {/* Footer — bottom right */}
          <div className="lock-footer">{l10n.t('\u00a9 2026 Accenture. All rights reserved')}</div>
        </div>
      ) : (
        <>
          <div ref={messagesRef} style={styles.messages}>
            {entries.length === 0 && !isActiveStreaming && (
              <div style={styles.empty}>
                <span
                  className="codicon codicon-comment-discussion"
                  style={{ fontSize: 32, marginBottom: 8, opacity: 0.3 }}
                />
                <span style={{ opacity: 0.5 }}>{l10n.t('Start a conversation')}</span>
              </div>
            )}

            <MessageListErrorBoundary>{renderedEntries}</MessageListErrorBoundary>

            {thinking && isActiveStreaming && <ThinkingIndicator />}

            <div ref={bottomRef} />
          </div>

          <div style={styles.inputArea}>
            {/* Hidden file input — triggered by the + button */}
            <input
              ref={fileInputRef}
              type="file"
              accept=".txt,.md,.markdown"
              style={{ display: 'none' }}
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (!file) {
                  return;
                }
                const ext = file.name.split('.').pop()?.toLowerCase() ?? '';
                if (!['txt', 'md', 'markdown'].includes(ext)) {
                  setAttachmentError(l10n.t('Only .txt and .md files are supported.'));
                  e.target.value = '';
                  return;
                }
                setAttachmentError(null);
                const reader = new FileReader();
                reader.onload = (ev) => {
                  const content = ev.target?.result as string;
                  setAttachment({
                    filename: file.name,
                    contentType: file.type || 'text/plain',
                    content,
                  });
                };
                reader.readAsText(file, 'utf-8');
                e.target.value = '';
              }}
            />
            {/* File type validation error */}
            {attachmentError && (
              <div
                style={{
                  fontSize: 11,
                  color: 'var(--vscode-inputValidation-errorForeground, #f48771)',
                  padding: '2px 4px',
                }}
              >
                {attachmentError}
              </div>
            )}
            {/* Attachment pill — shown when a file is attached */}
            {attachment && (
              <div style={styles.attachmentPill}>
                {attachmentUploading ? (
                  <span
                    className="codicon codicon-loading codicon-modifier-spin"
                    style={{ fontSize: 11, marginRight: 4, flexShrink: 0 }}
                    aria-label={l10n.t('Uploading…')}
                  />
                ) : (
                  <span
                    className="codicon codicon-file"
                    style={{ fontSize: 11, marginRight: 4, flexShrink: 0 }}
                  />
                )}
                <span
                  style={{
                    flex: 1,
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  }}
                >
                  {attachment.filename}
                </span>
                <button
                  onClick={() => {
                    setAttachment(null);
                    setAttachmentUploading(false);
                  }}
                  style={styles.attachmentRemove}
                  title={l10n.t('Remove attachment')}
                  aria-label={l10n.t('Remove attachment')}
                >
                  <span className="codicon codicon-close" style={{ fontSize: 10 }} />
                </button>
              </div>
            )}
            <div
              className={streaming ? 'construct-input-streaming' : ''}
              style={{
              ...styles.inputWrapper,
              border: (!streaming && (isInputFocused || input.trim().length > 0))
                ? '1px solid transparent'
                : streaming ? '1px solid transparent' : styles.inputWrapper.border,
              background: (!streaming && (isInputFocused || input.trim().length > 0))
                ? 'linear-gradient(var(--c-bg-white), var(--c-bg-white)) padding-box, linear-gradient(135deg, #46afb8, #d9a439) border-box'
                : streaming ? undefined : 'var(--c-bg-white)',
            }}>
              <textarea
                ref={textareaRef}
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={handleKeyDown}
                onFocus={() => setIsInputFocused(true)}
                onBlur={() => setIsInputFocused(false)}
                placeholder={chatMode === 'ask' ? l10n.t('Ask a question…') : l10n.t('Ask anything…')}
                disabled={streaming}
                rows={1}
                style={styles.textarea}
              />
              {/* Attach file button — opens file picker */}
              <button
                onClick={() => fileInputRef.current?.click()}
                disabled={streaming}
                style={{
                  ...styles.attachButton,
                  opacity: streaming ? 0.4 : attachment ? 1 : 0.7,
                  color: attachment
                    ? 'var(--vscode-textLink-foreground)'
                    : 'var(--vscode-foreground)',
                }}
                title={l10n.t('Attach a text file')}
                aria-label={l10n.t('Attach a text file')}
              >
                <span className="codicon codicon-add attach-icon" style={{ fontSize: 16 }} />
              </button>
              {streaming ? (
                <button
                  onClick={handleStop}
                  disabled={stopping}
                  className="stop-btn"
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    width: 28,
                    height: 28,
                    flexShrink: 0,
                    background: 'transparent !important',
                    backgroundColor: 'transparent !important',
                    border: 'none',
                    borderRadius: 6,
                    color: 'var(--vscode-foreground)',
                    cursor: stopping ? 'default' : 'pointer',
                    opacity: stopping ? 0.5 : 1,
                  }}
                  title={l10n.t('Stop generation')}
                >
                  <svg
                    width="18"
                    height="18"
                    viewBox="0 0 18 18"
                    fill="none"
                    xmlns="http://www.w3.org/2000/svg"
                  >
                    <circle
                      cx="9"
                      cy="9"
                      r="8"
                      stroke="currentColor"
                      strokeWidth="1.5"
                      fill="none"
                    />
                    <rect x="5.5" y="5.5" width="7" height="7" rx="1.5" fill="currentColor" />
                  </svg>
                </button>
              ) : (
                <button
                  onClick={() => handleSend()}
                  disabled={!input.trim() && !attachment}
                  style={{
                    ...styles.sendButton,
                    opacity: !input.trim() && !attachment ? 0.4 : 1,
                  }}
                  title={l10n.t('Send message')}
                >
                  <span className="codicon codicon-send" style={{ fontSize: 16 }} />
                </button>
              )}
            </div>
            <div style={styles.inputToolbar}>
              {activeClientName && (
                <>
                  <div style={styles.clientBadge} title={l10n.t('Client engagement: {0}', activeClientName)}>
                    <span
                      className="codicon codicon-organization"
                      style={{ fontSize: 11, marginRight: 4, flexShrink: 0 }}
                    />
                    <span style={styles.clientBadgeText}>{activeClientName}</span>
                  </div>
                  <div style={styles.toolbarSeparator} />
                </>
              )}
              <ModeToggle mode={chatMode} onChange={setChatMode} />
              <div style={styles.toolbarSeparator} />
              <ModelSwitcher
                value={selectedModel}
                ihModels={ihModels}
                onChange={setSelectedModel}
              />
            </div>
          </div>
        </>
      )}

      {/* ── Idle session warning modal ────────────────────────────────────────
          Rendered as a fixed overlay independent of authRequired so it sits on
          top of the full chat UI. Pointer events on the backdrop are disabled
          so only the dialog buttons are interactive — mouse movement across the
          backdrop does NOT trigger resetIdleTimer (handled by idleModalVisibleRef). */}
      {idleModalVisible && !authRequired && (
        <div style={styles.idleOverlay}>
          <div style={styles.idleDialog}>
            <div style={styles.idleDialogIcon}>
              <span className="codicon codicon-warning" />
            </div>
            <div style={styles.idleDialogTitle}>{l10n.t('Session expiring soon')}</div>
            <div style={styles.idleDialogBody}>
              {l10n.t("You've been inactive. Your session will sign out in")}
            </div>
            <div style={styles.idleDialogCountdown}>{idleCountdown}s</div>
            <div style={styles.idleDialogActions}>
              <button style={styles.idleStayButton} onClick={handleStaySignedIn}>
                {l10n.t('Stay Signed In')}
              </button>
              <button style={styles.idleSignOutButton} onClick={handleIdleSignOut}>
                {l10n.t('Sign Out')}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// --- Styles ---

const styles: Record<string, CSSProperties> = {
  container: {
    display: 'flex',
    flexDirection: 'column',
    height: '100vh',
    overflow: 'hidden',
    minWidth: 240,
    fontFamily: "'Inter', system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif",
    fontSize: 14,
    color: 'var(--c-text-primary)',
    lineHeight: 1.6,
    background: 'var(--c-bg-default)',
  },
  messages: {
    flex: 1,
    overflowY: 'auto',
    padding: '20px 16px 8px',
    background: 'var(--c-bg-default)',
  },
  empty: {
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    justifyContent: 'center',
    height: '100%',
    gap: 8,
    opacity: 0.6,
  },
  userBubble: {
    marginBottom: 16,
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'flex-end',
  },
  userBubbleInner: {
    maxWidth: '80%',
    background: 'var(--c-bg-muted)',
    color: 'var(--c-text-primary)',
    borderRadius: '16px 16px var(--c-radius-md) 16px',
    padding: '8px 12px',
    fontSize: 14,
    border: '1px solid var(--c-border-default)',
  },
  userAttachmentBadge: {
    display: 'flex',
    alignItems: 'center',
    fontSize: 10,
    opacity: 0.85,
    marginBottom: 4,
    background: 'rgba(0,0,0,0.18)',
    borderRadius: 4,
    padding: '2px 6px',
    maxWidth: '100%',
    overflow: 'hidden',
  },
  assistantBubble: {
    marginBottom: 16,
    color: 'var(--c-text-primary)',
    padding: '4px 0',
  },
  roleLabel: {
    fontSize: 12,
    fontWeight: 600,
    textTransform: 'uppercase' as const,
    letterSpacing: '0.05em',
    opacity: 0.7,
    marginBottom: 6,
  },
  userContent: {
    whiteSpace: 'pre-wrap',
    lineHeight: 1.6,
    fontSize: 13,
  },
  markdown: {
    lineHeight: 1.6,
  },
  thinkingBlock: {
    marginBottom: 16,
    border: '1px solid var(--c-border-default)',
    borderLeft: '3px solid var(--brand-teal)',
    borderRadius: 'var(--c-radius-md)',
    overflow: 'hidden',
    boxShadow: 'var(--c-shadow-sm)',
  },
  thinkingBlockHeader: {
    display: 'flex',
    alignItems: 'center',
    padding: '8px 12px',
    fontSize: 12,
    background: 'var(--c-bg-muted)',
    cursor: 'pointer',
    userSelect: 'none' as const,
  },
  thinkingBlockLabel: {
    fontWeight: 500,
    opacity: 0.7,
  },
  thinkingBlockDuration: {
    marginLeft: 'auto',
    marginRight: 8,
    fontSize: 11,
    opacity: 0.55,
    fontVariantNumeric: 'tabular-nums' as const,
    whiteSpace: 'nowrap' as const,
  },
  thinkingBlockContent: {
    margin: 0,
    padding: '8px 14px 4px',
    maxHeight: 300,
    overflowY: 'auto' as const,
    borderTop: '1px solid var(--c-border-default)',
    background: 'var(--c-bg-white)',
  },
  thinkingTimelineItem: {
    display: 'flex',
    alignItems: 'flex-start',
    gap: 10,
  },
  thinkingTimelineLeft: {
    display: 'flex',
    flexDirection: 'column' as const,
    alignItems: 'center',
    width: 10,
    flexShrink: 0,
    paddingTop: 4,
  },
  thinkingTimelineDot: {
    width: 6,
    height: 6,
    borderRadius: '50%',
    background: 'var(--brand-teal)',
    flexShrink: 0,
    opacity: 0.55,
  },
  thinkingTimelineDotActive: {
    opacity: 1,
    boxShadow: '0 0 0 2px rgba(70,175,184,0.25)',
  },
  thinkingTimelineLine: {
    width: 1,
    flexGrow: 1,
    minHeight: 10,
    marginTop: 2,
    background: 'var(--c-border-default)',
    opacity: 0.6,
  },
  thinkingTimelineText: {
    fontSize: 12,
    fontFamily: 'var(--vscode-editor-font-family)',
    lineHeight: 1.5,
    opacity: 0.75,
    wordBreak: 'break-word' as const,
    whiteSpace: 'pre-wrap' as const,
    paddingBottom: 10,
  },
  thinkingCursor: {
    display: 'inline-block',
    width: 2,
    height: '0.85em',
    background: 'var(--vscode-foreground)',
    marginLeft: 1,
    verticalAlign: 'text-bottom',
    animation: 'blink 1s step-start infinite',
    opacity: 0.7,
  },
  toolGroupBlock: {
    marginBottom: 16,
    border: '1px solid var(--c-border-default)',
    borderRadius: 'var(--c-radius-md)',
    overflow: 'hidden',
    boxShadow: 'var(--c-shadow-sm)',
  },
  toolGroupHeader: {
    display: 'flex',
    alignItems: 'center',
    padding: '10px 14px',
    fontSize: 13,
    fontWeight: 600,
    background: 'var(--c-bg-muted)',
    cursor: 'pointer',
    userSelect: 'none' as const,
    letterSpacing: '0.02em',
    borderBottom: '1px solid var(--c-border-default)',
    color: 'var(--c-text-primary)',
  },
  toolGroupName: {
    fontFamily: 'var(--vscode-editor-font-family)',
    fontWeight: 700,
    fontSize: 13,
    flexShrink: 0,
  },
  toolBlock: {
    marginBottom: 16,
    border: '1px solid var(--c-border-default)',
    borderRadius: 'var(--c-radius-md)',
    overflow: 'hidden',
    boxShadow: 'var(--c-shadow-sm)',
  },
  toolHeader: {
    display: 'flex',
    alignItems: 'center',
    padding: '8px 12px',
    fontSize: 12,
    background: 'var(--c-bg-muted)',
    cursor: 'pointer',
    userSelect: 'none' as const,
    color: 'var(--c-text-primary)',
  },
  toolName: {
    fontFamily: 'var(--vscode-editor-font-family)',
    fontWeight: 500,
    flexShrink: 0,
  },
  toolSummary: {
    marginLeft: 8,
    fontSize: 11,
    opacity: 0.55,
    fontFamily: 'var(--vscode-editor-font-family)',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap' as const,
    minWidth: 0,
    flex: '1 1 0',
  },
  toolDuration: {
    marginLeft: 'auto',
    fontSize: 11,
    opacity: 0.5,
    fontFamily: 'var(--vscode-editor-font-family)',
    flexShrink: 0,
  },
  toolCancel: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    width: 20,
    height: 20,
    marginLeft: 'auto',
    background: 'transparent',
    border: 'none',
    color: 'var(--vscode-foreground)',
    cursor: 'pointer',
    opacity: 0.5,
    borderRadius: 3,
    fontSize: 12,
    flexShrink: 0,
  },
  toolResult: {
    margin: 0,
    padding: '8px 10px',
    fontSize: 12,
    fontFamily: 'var(--vscode-editor-font-family)',
    background: 'var(--c-bg-panel)',
    color: 'var(--c-text-secondary)',
    whiteSpace: 'pre-wrap',
    wordBreak: 'break-all',
    maxHeight: 200,
    overflowY: 'auto',
    borderTop: '1px solid var(--c-border-default)',
  },
  errorBlock: {
    display: 'flex',
    alignItems: 'flex-start',
    padding: '8px 10px',
    marginBottom: 12,
    fontSize: 12,
    color: 'var(--vscode-errorForeground)',
    background: 'var(--vscode-inputValidation-errorBackground, transparent)',
    borderRadius: 6,
    border: '1px solid var(--vscode-inputValidation-errorBorder, var(--vscode-errorForeground))',
    wordBreak: 'break-word' as const,
    overflowWrap: 'anywhere' as const,
    minWidth: 0,
    overflow: 'hidden',
  },
  thinking: {
    display: 'flex',
    alignItems: 'center',
    padding: '8px 0',
    marginBottom: 12,
    gap: 8,
  },
  thinkingLabel: {
    fontSize: 13,
    fontWeight: 500,
    background: 'linear-gradient(90deg, var(--c-text-primary) 0%, #aaa 47.6%, var(--c-text-primary) 94.23%)',
    backgroundSize: '200% auto',
    WebkitBackgroundClip: 'text',
    WebkitTextFillColor: 'transparent',
    backgroundClip: 'text',
    animation: 'shimmer 2s linear infinite',
  },

  toolDetails: {
    borderTop: '1px solid var(--vscode-panel-border)',
    padding: '8px 8px 4px',
    display: 'flex',
    flexDirection: 'column' as const,
    gap: 6,
  },
  toolBlockNested: {
    border: '1px solid var(--vscode-panel-border)',
    borderRadius: 4,
    overflow: 'hidden',
    background: 'var(--vscode-editor-background)',
  },
  toolSection: {
    padding: 0,
  },
  toolSectionLabel: {
    fontSize: 10,
    fontWeight: 600,
    textTransform: 'uppercase' as const,
    letterSpacing: '0.05em',
    opacity: 0.5,
    padding: '6px 10px 2px',
  },
  toolProgress: {
    margin: 0,
    padding: '8px 10px',
    fontSize: 12,
    borderTop: '1px solid var(--vscode-panel-border)',
  },
  journeyCard: {
    marginBottom: 16,
    padding: '10px 12px',
    borderRadius: 'var(--c-radius-md)',
    border: '1px solid var(--c-border-default)',
    borderLeft: '3px solid var(--brand-teal)',
    background: 'var(--c-bg-white)',
    boxShadow: 'var(--c-shadow-sm)',
  },
  journeyCardHeader: {
    display: 'flex',
    alignItems: 'center',
    gap: 8,
  },
  journeyCardTitle: {
    fontSize: 11,
    fontWeight: 600,
    textTransform: 'uppercase' as const,
    letterSpacing: '0.05em',
    color: 'var(--brand-teal)',
  },
  journeyCardLabel: {
    fontSize: 13,
    fontWeight: 600,
    lineHeight: 1.3,
  },
  journeyCardDesc: {
    fontSize: 12,
    opacity: 0.7,
    marginTop: 4,
    lineHeight: 1.4,
    paddingLeft: 24,
  },
  journeyCardMeta: {
    display: 'flex',
    alignItems: 'center',
    gap: 4,
    marginTop: 6,
    fontSize: 11,
    opacity: 0.5,
    paddingLeft: 24,
  },
  inputArea: {
    padding: '8px 12px 12px',
    background: 'var(--c-bg-default)',
    borderTop: '1px solid var(--c-border-default)',
  },
  inputWrapper: {
    display: 'flex',
    alignItems: 'center',
    gap: 8,
    background: 'var(--c-bg-white)',
    border: '1px solid var(--c-border-default)',
    borderRadius: 15,
    padding: '10px 12px',
    boxShadow: 'var(--c-shadow-sm)',
  },
  textarea: {
    flex: 1,
    resize: 'none',
    border: 'none',
    outline: 'none',
    background: 'transparent',
    color: 'var(--vscode-input-foreground)',
    fontFamily: 'var(--vscode-font-family)',
    fontSize: 'var(--vscode-font-size)',
    lineHeight: 1.5,
    padding: 0,
    maxHeight: 200,
  },
  sendButton: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    width: 34,
    height: 34,
    flexShrink: 0,
    background: 'var(--gradient-chat-send)',
    color: '#ffffff',
    border: 'none',
    borderRadius: '50%',
    cursor: 'pointer',
    boxShadow: '0 2px 8px rgba(70,175,184,0.35)',
    transition: 'opacity 150ms ease-in-out',
  },
  attachButton: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    width: 34,
    height: 34,
    flexShrink: 0,
    background: 'rgba(128,128,128,0.18)',
    border: 'none',
    borderRadius: '50%',
    cursor: 'pointer',
    padding: 0,
    color: 'var(--vscode-foreground)',
    opacity: 0.85,
  },
  attachmentPill: {
    display: 'flex',
    alignItems: 'center',
    gap: 4,
    background: 'var(--vscode-badge-background)',
    color: 'var(--vscode-badge-foreground)',
    borderRadius: 4,
    padding: '2px 6px',
    fontSize: 11,
    marginBottom: 6,
    maxWidth: '100%',
    overflow: 'hidden',
  },
  attachmentRemove: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    background: 'transparent',
    border: 'none',
    cursor: 'pointer',
    color: 'inherit',
    padding: 0,
    flexShrink: 0,
    opacity: 0.7,
  },
  inputToolbar: {
    display: 'flex',
    alignItems: 'center',
    padding: '6px 4px 0',
    flexWrap: 'nowrap' as const,
    minWidth: 0,
  },
  clientBadge: {
    display: 'inline-flex',
    alignItems: 'center',
    borderRadius: 4,
    border: '1px solid var(--vscode-panel-border)',
    padding: '2px 8px',
    fontSize: 11,
    fontFamily: 'var(--vscode-font-family)',
    color: 'var(--vscode-foreground)',
    opacity: 0.85,
    flexShrink: 0,
    maxWidth: 160,
    overflow: 'hidden',
  },
  clientBadgeText: {
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap' as const,
  },
  toolbarSeparator: {
    width: 1,
    height: 14,
    background: 'var(--c-border-default)',
    margin: '0 6px',
    flexShrink: 0,
  },
  modeToggle: {
    display: 'inline-flex',
    alignItems: 'center',
    borderRadius: 'var(--c-radius-sm)',
    border: '1px solid var(--c-border-default)',
    overflow: 'hidden',
    flexShrink: 0,
    background: 'var(--c-bg-panel)',
  },
  modeToggleBtn: {
    display: 'inline-flex',
    alignItems: 'center',
    padding: '2px 8px',
    fontSize: 11,
    background: 'transparent',
    color: 'var(--c-text-muted)',
    border: 'none',
    cursor: 'pointer',
    opacity: 0.7,
    transition: 'background 150ms ease-in-out, opacity 150ms ease-in-out',
    whiteSpace: 'nowrap' as const,
  },
  modeToggleBtnActive: {
    background: 'var(--brand-gradient)',
    color: '#ffffff',
    opacity: 1,
  },
  modelSwitcher: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 4,
    padding: '2px 8px 2px 6px',
    borderRadius: 4,
    cursor: 'pointer',
    background: 'transparent',
    border: '1px solid transparent',
    transition: 'background 0.15s, border-color 0.15s',
  },
  modelIcon: {
    fontSize: 12,
    opacity: 0.6,
  },
  modelSelect: {
    appearance: 'none' as const,
    background: 'transparent',
    border: 'none',
    outline: 'none',
    color: 'var(--vscode-foreground)',
    fontFamily: 'var(--vscode-font-family)',
    fontSize: 11,
    cursor: 'pointer',
    padding: 0,
    opacity: 0.7,
  },
  modelTrigger: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 5,
    padding: '3px 8px 3px 7px',
    borderRadius: 8,
    border: '1px solid var(--c-border-default)',
    background: 'var(--c-bg-panel)',
    color: 'var(--vscode-foreground)',
    fontFamily: 'var(--vscode-font-family)',
    fontSize: 11,
    cursor: 'pointer',
    whiteSpace: 'nowrap' as const,
    transition: 'border-color 0.15s, box-shadow 0.15s',
    boxShadow: 'none',
  },
  modelTriggerLabel: {
    fontSize: 11,
    fontWeight: 500,
    opacity: 0.85,
    letterSpacing: '0.01em',
  },
  modelDropdown: {
    position: 'absolute' as const,
    bottom: 'calc(100% + 6px)',
    right: 0,
    minWidth: 180,
    maxWidth: 'calc(100vw - 16px)',
    background: 'var(--vscode-editorWidget-background, var(--c-bg-white))',
    border: '1px solid var(--c-border-default)',
    borderRadius: 12,
    boxShadow: '0 8px 24px rgba(0,0,0,0.12), 0 2px 8px rgba(0,0,0,0.08)',
    padding: '6px',
    zIndex: 9999,
    overflow: 'hidden',
  },
  modelDropdownItem: {
    display: 'flex',
    alignItems: 'center',
    gap: 8,
    width: '100%',
    padding: '7px 10px',
    borderRadius: 8,
    border: '1px solid transparent',
    background: 'transparent',
    color: 'var(--vscode-foreground)',
    fontFamily: 'var(--vscode-font-family)',
    fontSize: 13,
    cursor: 'pointer',
    textAlign: 'left' as const,
    transition: 'background 0.1s',
    overflow: 'hidden',
    whiteSpace: 'nowrap' as const,
  },
  modelDropdownItemActive: {
    background: 'linear-gradient(var(--c-bg-hover), var(--c-bg-hover)) padding-box, linear-gradient(135deg, #46afb8, #d9a439) border-box',
    border: '1px solid transparent',
    fontWeight: 600,
  },
  elicitCard: {
    marginBottom: 16,
    borderRadius: 'var(--c-radius-md)',
    border: '1px solid var(--c-border-default)',
    borderLeft: '3px solid var(--brand-teal)',
    background: 'var(--c-bg-white)',
    overflow: 'hidden',
    boxShadow: 'var(--c-shadow-sm)',
  },
  elicitHeader: {
    display: 'flex',
    alignItems: 'center',
    gap: 6,
    padding: '8px 10px',
    borderBottom: '1px solid var(--c-border-default)',
    background: 'var(--c-bg-muted)',
  },
  elicitTitle: {
    fontSize: 11,
    fontWeight: 600,
    textTransform: 'uppercase' as const,
    letterSpacing: '0.05em',
    color: 'var(--brand-teal)',
    flex: 1,
  },
  elicitDismiss: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    width: 20,
    height: 20,
    background: 'transparent',
    border: 'none',
    color: 'var(--vscode-foreground)',
    cursor: 'pointer',
    opacity: 0.5,
    borderRadius: 3,
    fontSize: 12,
    flexShrink: 0,
  },
  elicitMessage: {
    padding: '8px 10px',
    fontSize: 13,
    lineHeight: 1.5,
  },
  elicitFields: {
    padding: '0 10px 8px',
    display: 'flex',
    flexDirection: 'column',
    gap: 10,
  },
  elicitField: {
    display: 'flex',
    flexDirection: 'column',
    gap: 3,
  },
  elicitFieldHeader: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 4,
  },
  inferButton: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 4,
    padding: '2px 8px',
    fontSize: 11,
    fontFamily: 'var(--vscode-font-family)',
    background: 'var(--vscode-button-secondaryBackground, transparent)',
    color: 'var(--vscode-button-secondaryForeground, var(--vscode-foreground))',
    border: '1px solid var(--vscode-panel-border)',
    borderRadius: 4,
    cursor: 'pointer',
    opacity: 0.8,
    whiteSpace: 'nowrap' as const,
  },
  elicitTextarea: {
    padding: '6px 8px',
    fontSize: 13,
    fontFamily: 'var(--vscode-font-family)',
    background: 'var(--vscode-input-background)',
    color: 'var(--vscode-input-foreground)',
    border: '1px solid var(--vscode-input-border, var(--vscode-panel-border))',
    borderRadius: 4,
    outline: 'none',
    resize: 'vertical' as const,
    lineHeight: 1.5,
    minHeight: 60,
  },
  elicitLabel: {
    fontSize: 12,
    fontWeight: 500,
    display: 'flex',
    alignItems: 'center',
    gap: 2,
  },
  elicitRequired: {
    color: 'var(--vscode-errorForeground)',
    fontSize: 12,
    marginLeft: 1,
  },
  elicitFieldDesc: {
    fontSize: 11,
    opacity: 0.6,
    lineHeight: 1.4,
  },
  elicitInput: {
    padding: '4px 8px',
    fontSize: 13,
    fontFamily: 'var(--vscode-font-family)',
    background: 'var(--vscode-input-background)',
    color: 'var(--vscode-input-foreground)',
    border: '1px solid var(--vscode-input-border, var(--vscode-panel-border))',
    borderRadius: 4,
    outline: 'none',
  },
  elicitSelect: {
    padding: '4px 8px',
    fontSize: 13,
    fontFamily: 'var(--vscode-font-family)',
    background: 'var(--vscode-input-background)',
    color: 'var(--vscode-input-foreground)',
    border: '1px solid var(--vscode-input-border, var(--vscode-panel-border))',
    borderRadius: 4,
    outline: 'none',
    cursor: 'pointer',
  },
  elicitCheckboxLabel: {
    display: 'flex',
    alignItems: 'center',
    gap: 6,
    fontSize: 13,
    cursor: 'pointer',
  },
  elicitCheckboxGroup: {
    display: 'flex',
    flexDirection: 'column',
    gap: 4,
    paddingLeft: 2,
  },
  elicitActions: {
    display: 'flex',
    alignItems: 'center',
    gap: 8,
    padding: '6px 10px 10px',
  },
  elicitSubmit: {
    padding: '4px 14px',
    fontSize: 12,
    background: 'var(--brand-gradient)',
    color: '#ffffff',
    border: 'none',
    borderRadius: 'var(--c-radius-sm)',
    cursor: 'pointer',
    fontWeight: 500,
  },
  elicitDecline: {
    padding: '4px 14px',
    fontSize: 12,
    background: 'transparent',
    color: 'var(--c-text-secondary)',
    border: '1px solid var(--c-border-default)',
    borderRadius: 'var(--c-radius-sm)',
    cursor: 'pointer',
    fontWeight: 500,
  },
  elicitStatusLabel: {
    fontSize: 12,
    opacity: 0.6,
    fontStyle: 'italic',
  },
  toolSelectionGrid: {
    display: 'flex',
    flexDirection: 'column' as const,
    gap: 6,
    padding: '4px 10px 10px',
  },
  toolSelectionButton: {
    display: 'flex',
    flexDirection: 'column' as const,
    alignItems: 'flex-start',
    gap: 2,
    padding: '8px 12px',
    fontSize: 13,
    fontFamily: 'var(--vscode-font-family)',
    background: 'var(--vscode-button-secondaryBackground, transparent)',
    color: 'var(--vscode-button-secondaryForeground, var(--vscode-foreground))',
    border: '1px solid var(--vscode-panel-border)',
    borderRadius: 4,
    cursor: 'pointer',
    textAlign: 'left' as const,
    width: '100%',
  },
  toolSelectionLabel: {
    fontWeight: 500,
    fontSize: 13,
  },
  toolSelectionDesc: {
    fontSize: 11,
    opacity: 0.7,
    lineHeight: 1.4,
  },
  toolSelectionSelected: {
    display: 'flex',
    alignItems: 'center',
    gap: 6,
    padding: '6px 10px',
    fontSize: 13,
    opacity: 0.8,
    fontStyle: 'italic' as const,
  },

  // ── Idle session warning modal ────────────────────────────────────────────
  idleOverlay: {
    position: 'fixed' as const,
    inset: 0,
    zIndex: 1000,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    // Backdrop: semi-transparent, blurred. pointerEvents 'none' on the overlay
    // itself would block the buttons inside, so we leave it clickable and rely
    // solely on the idleModalVisibleRef guard in handleActivity.
    background: 'color-mix(in srgb, var(--vscode-editor-background) 70%, transparent)',
    backdropFilter: 'blur(2px)',
  },
  idleDialog: {
    display: 'flex',
    flexDirection: 'column' as const,
    alignItems: 'center',
    gap: 12,
    padding: '28px 24px 24px',
    maxWidth: 320,
    width: '90%',
    borderRadius: 'var(--c-radius-lg)',
    background: 'var(--c-bg-white)',
    border: '1px solid var(--c-border-default)',
    boxShadow: 'var(--c-shadow-md)',
    textAlign: 'center' as const,
  },
  idleDialogIcon: {
    fontSize: 36,
    color: 'var(--vscode-notificationsWarningIcon-foreground, #cca700)',
    lineHeight: 1,
  },
  idleDialogTitle: {
    fontSize: 16,
    fontWeight: 600,
    color: 'var(--vscode-foreground)',
    lineHeight: 1.3,
  },
  idleDialogBody: {
    fontSize: 13,
    opacity: 0.75,
    color: 'var(--vscode-foreground)',
    lineHeight: 1.5,
  },
  idleDialogCountdown: {
    fontSize: 40,
    fontWeight: 700,
    fontVariantNumeric: 'tabular-nums' as const,
    color: 'var(--vscode-notificationsWarningIcon-foreground, #cca700)',
    lineHeight: 1,
    letterSpacing: '-0.02em',
  },
  idleDialogActions: {
    display: 'flex',
    gap: 10,
    justifyContent: 'center',
    marginTop: 8,
    flexWrap: 'wrap' as const,
  },
  idleStayButton: {
    background: 'var(--brand-gradient)',
    color: '#ffffff',
    border: 'none',
    borderRadius: 'var(--c-radius-md)',
    padding: '8px 20px',
    fontSize: 13,
    fontWeight: 600,
    cursor: 'pointer',
  },
  idleSignOutButton: {
    background: 'transparent',
    color: 'var(--c-text-secondary)',
    border: '1px solid var(--c-border-default)',
    borderRadius: 'var(--c-radius-md)',
    padding: '8px 20px',
    fontSize: 13,
    fontWeight: 500,
    cursor: 'pointer',
  },
};

const globalCSS = `
  html, body { margin: 0; padding: 0; height: 100%; overflow: hidden; }

  /* ── Canvas brand tokens (exact from LoginPage.tsx + tokens.scss) ───────── */
  :root {
    /* ── Brand tokens ── */
    --brand-teal:            #46afb8;
    --brand-gold:            #d9a439;
    --brand-gradient:        linear-gradient(57.68deg, #46afb8 5.05%, #d9a439 97.15%);
    --brand-gradient-border: linear-gradient(135deg, hsl(175 55% 60%), hsl(150 35% 58%) 50%, hsl(40 60% 58%));
    --gradient-chat-send:    linear-gradient(135deg, hsl(175,45%,55%), hsl(40,60%,60%));
    /* ── Canvas UI tokens (light mode) ── */
    --c-bg-default:       #fcfcfc;
    --c-bg-muted:         #f5f8f8;
    --c-bg-panel:         #f3f4f4;
    --c-bg-white:         #ffffff;
    --c-bg-hover:         #f5f5f5;
    --c-text-primary:     #1e163c;
    --c-text-secondary:   #74777a;
    --c-text-muted:       #74777a;
    --c-text-tertiary:    #9ca3af;
    --c-border-default:   #dfe7e8;
    --c-border-light:     #eaeaea;
    --c-shadow-sm:        0 1px 2px rgba(0,0,0,0.05);
    --c-shadow-md:        0 4px 6px rgba(0,0,0,0.1);
    --c-shadow-card:      0 4px 12px rgba(0,0,0,0.08);
    --c-radius-sm:        4px;
    --c-radius-md:        8px;
    --c-radius-lg:        12px;
    --c-radius-xl:        16px;
    /* ── Lock screen tokens ── */
    --lock-page-bg:        #fbfdfc;
    --lock-card-inner-bg:  rgba(255,255,255,0.88);
    --lock-text-primary:   #1e163c;
    --lock-text-secondary: #74777a;
    --lock-footer:         rgba(0,0,0,0.32);
  }
  body.vscode-dark, body.vscode-high-contrast {
    /* ── Canvas dark mode tokens ── */
    --c-bg-default:       #14141f;
    --c-bg-muted:         #1a1a27;
    --c-bg-panel:         #1f1f2e;
    --c-bg-white:         #14141f;
    --c-bg-hover:         #1f1f2e;
    --c-text-primary:     #ffffff;
    --c-text-secondary:   #a7adb4;
    --c-text-muted:       #a7adb4;
    --c-text-tertiary:    #6b7280;
    --c-border-default:   #2a3137;
    --c-border-light:     #353945;
    --c-shadow-sm:        0 1px 2px rgba(0,0,0,0.25);
    --c-shadow-md:        0 4px 6px rgba(0,0,0,0.4);
    --c-shadow-card:      0 4px 12px rgba(0,0,0,0.35);
    /* ── Lock screen dark tokens ── */
    --lock-page-bg:        #14141f;
    --lock-card-inner-bg:  rgba(26,26,39,0.88);
    --lock-text-primary:   #ffffff;
    --lock-text-secondary: #a7adb4;
    --lock-footer:         rgba(255,255,255,0.28);
  }

  /* Attach (+) button icon: white in dark mode */
  body.vscode-dark .attach-icon,
  body.vscode-high-contrast .attach-icon {
    color: #ffffff !important;
  }

  /* ── Lock screen — full column layout ─────────────────────────────────── */
  .lock-screen {
    flex: 1;
    display: flex;
    flex-direction: column;
    padding: 0;
    background-color: var(--lock-page-bg);
    background-image: linear-gradient(180deg, var(--lock-page-bg) 0%, #efece5 100%);
    position: relative;
    overflow: hidden;
    font-family: 'Inter', system-ui, -apple-system, sans-serif;
    /* fluid base: scales with viewport width, clamped to sane range */
    font-size: clamp(9px, 2.4vw, 15px);
  }
  body.vscode-dark .lock-screen,
  body.vscode-high-contrast .lock-screen {
    background-image: linear-gradient(180deg, #14141f 0%, #1a1a2e 100%);
  }

  /* ── Header bar: Accenture > | ◎ REINVENTION.AI ───────────────────────── */
  .lock-header {
    display: flex;
    align-items: center;
    gap: clamp(8px, 2vw, 12px);
    padding: clamp(10px, 2.5vh, 18px) clamp(12px, 3.5vw, 24px) clamp(6px, 1.5vh, 12px);
    flex-shrink: 0;
  }
  .lock-header-chevron {
    display: flex;
    align-items: center;
    flex-shrink: 0;
  }
  .lock-header-divider {
    width: 1px;
    height: clamp(16px, 2.5vw, 27px);
    background: rgba(86,111,113,0.7);
    flex-shrink: 0;
  }
  body.vscode-dark .lock-header-divider,
  body.vscode-high-contrast .lock-header-divider {
    background: rgba(86,111,113,0.5);
  }
  .lock-header-logo-icon {
    display: flex;
    align-items: center;
    flex-shrink: 0;
  }
  .lock-header-brand {
    font-size: clamp(12px, 1.8vw, 20px);
    font-weight: 500;
    letter-spacing: 0.05em;
    color: var(--lock-text-primary);
  }
  .lock-header-brand strong {
    font-weight: 800;
  }

  /* ── Main area — centered stack: branding over card ────────────────────── */
  .lock-main {
    flex: 1;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 0;
    padding: clamp(8px, 2.5vh, 24px) clamp(12px, 4vw, 24px) clamp(20px, 5vh, 36px);
    transform: translateY(clamp(-80px, -5vh, -30px));
    min-height: 0;
  }
  /* Tight wrapper that auto-sizes to content — glow ::before is bounded by this */
  .lock-content-group {
    position: relative;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: clamp(16px, 3.2vh, 28px);
    z-index: 1;
  }
  /* Glow spotlight — anchored to content block, not the full-height flex container */
  .lock-content-group::before {
    content: '';
    position: absolute;
    left: 50%;
    top: 50%;
    transform: translate(-50%, -50%);
    width: 500px;
    height: 380px;
    background-image:
      radial-gradient(at 63% 42%, rgba(217,164,57,0.30) 0%, rgba(217,164,57,0) 55%),
      radial-gradient(at 37% 58%, rgba(70,175,184,0.28) 0%, rgba(70,175,184,0) 55%);
    filter: blur(28px);
    pointer-events: none;
    z-index: -1;
  }
  body.vscode-dark .lock-content-group::before,
  body.vscode-high-contrast .lock-content-group::before {
    background-image:
      radial-gradient(at 63% 42%, rgba(217,164,57,0.13) 0%, rgba(217,164,57,0) 55%),
      radial-gradient(at 37% 58%, rgba(70,175,184,0.13) 0%, rgba(70,175,184,0) 55%);
  }
  /* Keep consistent centering on narrow panels */
  @media (max-width: 320px) {
    .lock-main {
      flex-direction: column;
      align-items: center;
      transform: translateY(clamp(-40px, -3vh, -10px));
    }
    .lock-branding {
      width: auto;
      text-align: center;
    }
    .lock-badge-wrap {
      display: flex;
      justify-content: center;
    }
  }

  /* Branding */
  .lock-branding {
    flex: 0 0 auto;
    width: min(100%, clamp(220px, 45vw, 380px));
    text-align: center;
    position: relative;
    z-index: 1;
    display: flex;
    flex-direction: column;
    align-items: center;
  }

  /* AI-DRIVEN badge + sparkle wrapper */
  .lock-badge-wrap {
    position: relative;
    display: inline-block;
    margin-bottom: clamp(10px, 2.5vh, 18px);
    padding-top: 8px;
  }
  /* Gold dual-star sparkle — exact Canvas token positioning */
  .lock-sparkle {
    position: absolute;
    top: -8px;
    right: -16px;
    display: flex;
    align-items: center;
    pointer-events: none;
  }
  .lock-badge {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    height: clamp(22px, 3.2vw, 36px);
    border-radius: 18px;
    font-size: clamp(10px, 1.4vw, 17px);
    font-weight: 400;
    letter-spacing: 1.8px;
    padding: 0 clamp(10px, 2vw, 18px);
    background: var(--brand-gradient);
    color: #fbfdfc;
    text-transform: uppercase;
  }
  .lock-wordmark {
    display: block;
    font-size: clamp(24px, 6vw, 42px);
    font-weight: 200;
    letter-spacing: -1.5px;
    line-height: 1.1;
    background: var(--brand-gradient);
    -webkit-background-clip: text;
    -webkit-text-fill-color: transparent;
    background-clip: text;
    color: transparent;
    margin-bottom: clamp(5px, 1.2vh, 9px);
    font-family: 'Inter', system-ui, -apple-system, sans-serif;
  }
  .lock-tagline {
    font-size: clamp(10px, 1.5vw, 16px);
    font-weight: 300;
    letter-spacing: -0.3px;
    color: var(--lock-text-primary);
    line-height: 1.4;
    white-space: normal;
  }

  /* Right: card */
  .lock-card-wrapper {
    position: relative;
    flex: 1;
    min-width: 0;
    max-width: clamp(180px, 48vw, 300px);
    z-index: 1;
  }
  .lock-card-glow {
    position: absolute;
    inset: -14px;
    border-radius: 28px;
    background: linear-gradient(135deg,
      hsl(175 55% 60% / 0.35),
      hsl(150 35% 58% / 0.35),
      hsl(40  60% 58% / 0.35));
    filter: blur(22px);
    pointer-events: none;
  }
  .lock-card-border {
    border-radius: 22px;
    padding: 1px;
    background: var(--brand-gradient-border);
  }
  .lock-card {
    border-radius: 21px;
    padding: clamp(16px, 3.5vw, 30px) clamp(14px, 3vw, 27px) clamp(14px, 3vw, 27px);
    background: var(--lock-card-inner-bg);
    backdrop-filter: blur(8px);
    -webkit-backdrop-filter: blur(8px);
    box-shadow: inset 0 0 20px 6px rgba(255,255,255,0.08);
    text-align: center;
  }
  .lock-card-title {
    font-size: clamp(14px, 2.2vw, 22px);
    font-weight: 400;
    letter-spacing: -0.04em;
    color: var(--lock-text-primary);
    margin-bottom: clamp(14px, 3vw, 24px);
    font-family: 'Inter', system-ui, -apple-system, sans-serif;
    text-align: left;
  }
  .lock-sign-in-btn {
    width: 100%;
    height: clamp(38px, 5.5vw, 60px);
    background: var(--brand-gradient);
    color: #ffffff;
    border: none;
    border-radius: clamp(8px, 1.2vw, 12px);
    font-size: clamp(13px, 1.8vw, 21px);
    font-weight: 500;
    cursor: pointer;
    display: flex;
    align-items: center;
    justify-content: center;
    gap: clamp(6px, 1vw, 10px);
    font-family: 'Inter', system-ui, -apple-system, sans-serif;
    transition: opacity 0.15s ease;
  }
  .lock-sign-in-btn:hover { opacity: 0.88; }
  /* Help text */
  .lock-help {
    margin: clamp(10px, 2vw, 18px) 0 0;
    font-size: clamp(10px, 1.3vw, 15px);
    color: var(--lock-text-secondary);
    text-align: center;
    line-height: 1.5;
    white-space: normal;
  }
  .lock-help a {
    color: var(--brand-teal);
    font-weight: 500;
    text-decoration: none;
  }
  .lock-help a:hover { text-decoration: underline; }
  /* Footer — bottom RIGHT aligned */
  .lock-footer {
    position: absolute;
    bottom: clamp(8px, 1.5vh, 15px);
    right: clamp(10px, 2.5vw, 21px);
    font-size: clamp(9px, 1.2vw, 15px);
    color: var(--lock-footer);
    letter-spacing: 0.02em;
  }

  @keyframes pulse {
    0%, 100% { opacity: 0.2; }
    50% { opacity: 0.6; }
  }

  @keyframes blink {
    0%, 100% { opacity: 0.7; }
    50% { opacity: 0; }
  }

  /* ── Canvas chat thinking shimmer ── */
  @keyframes shimmer {
    to { background-position: 200% center; }
  }
  /* ── Canvas rotate spinner ── */
  @keyframes rotateLoader {
    from { transform: rotate(0deg); }
    to   { transform: rotate(360deg); }
  }
  /* ── Canvas card pop-in (phase cards) ── */
  @keyframes cardPopIn {
    from { opacity: 0; transform: translateY(12px) scale(0.97); }
    to   { opacity: 1; transform: translateY(0)   scale(1); }
  }

  /* ── Canvas thinking shimmer text ── */
  .canvas-thinking-shimmer {
    background: linear-gradient(90deg, var(--c-text-primary) 0%, #aaa 47.6%, var(--c-text-primary) 94.23%);
    background-size: 200% auto;
    background-clip: text;
    -webkit-background-clip: text;
    -webkit-text-fill-color: transparent;
    animation: shimmer 2s linear infinite;
  }

  /* ── Canvas dot pattern (board/messages bg) ── */
  .canvas-dot-bg {
    background-color: var(--c-bg-muted);
    background-image: radial-gradient(circle, rgba(156,163,175,0.4) 1px, transparent 1px);
    background-size: 16px 16px;
  }

  .markdown-body pre {
    background: var(--vscode-textCodeBlock-background);
    padding: 12px;
    border-radius: 6px;
    overflow-x: auto;
    margin: 8px 0;
  }

  .markdown-body code {
    font-family: var(--vscode-editor-font-family);
    font-size: var(--vscode-editor-font-size);
  }

  .markdown-body :not(pre) > code {
    background: var(--vscode-textCodeBlock-background);
    padding: 2px 5px;
    border-radius: 3px;
  }

  .markdown-body p { margin: 0 0 8px; }
  .markdown-body p:last-child { margin-bottom: 0; }
  .markdown-body ul, .markdown-body ol { padding-left: 20px; margin: 4px 0 8px; }
  .markdown-body blockquote {
    border-left: 3px solid var(--vscode-textBlockQuote-border);
    margin: 4px 0 8px;
    padding: 4px 12px;
    opacity: 0.8;
  }
  .markdown-body a { color: var(--vscode-textLink-foreground); }
  .markdown-body table { border-collapse: collapse; margin: 8px 0; }
  .markdown-body th, .markdown-body td {
    border: 1px solid var(--vscode-panel-border);
    padding: 4px 8px;
  }

  textarea::placeholder { color: var(--vscode-input-placeholderForeground); }
  * { box-sizing: border-box; }

  button.stop-btn {
    background: transparent !important;
    background-color: transparent !important;
    box-shadow: none !important;
  }
  button.stop-btn:hover:not(:disabled) { background: var(--vscode-toolbar-hoverBackground, rgba(90,93,94,0.31)) !important; }

  .elicit-checkbox {
    appearance: none;
    -webkit-appearance: none;
    width: 16px;
    height: 16px;
    min-width: 16px;
    min-height: 16px;
    margin: 0;
    border: 1px solid var(--vscode-checkbox-border, var(--vscode-input-border, var(--vscode-panel-border)));
    border-radius: 3px;
    background: var(--vscode-checkbox-background, var(--vscode-input-background));
    cursor: pointer;
    position: relative;
    vertical-align: middle;
    transition: background 0.1s, border-color 0.1s;
  }
  .elicit-checkbox:checked {
    background: var(--vscode-checkbox-selectBackground, var(--vscode-focusBorder));
    border-color: var(--vscode-checkbox-selectBorder, var(--vscode-checkbox-selectBackground, var(--vscode-focusBorder)));
  }
  .elicit-checkbox:checked::after {
    content: '';
    position: absolute;
    left: 4px;
    top: 1px;
    width: 5px;
    height: 9px;
    border: solid var(--vscode-checkbox-foreground, #fff);
    border-width: 0 2px 2px 0;
    transform: rotate(45deg);
  }
  .elicit-checkbox:focus-visible {
    outline: 1px solid var(--vscode-focusBorder);
    outline-offset: 1px;
  }
  .elicit-checkbox:disabled {
    opacity: 0.5;
    cursor: default;
  }

  /* ── Streaming border animation on chat input ──────────────────────────── */
  @property --construct-border-angle {
    syntax: '<angle>';
    initial-value: 0deg;
    inherits: false;
  }
  @keyframes constructBorderSpin {
    to { --construct-border-angle: 360deg; }
  }
  .construct-input-streaming {
    animation: constructBorderSpin 2s linear infinite !important;
    border: 1px solid transparent !important;
    background:
      linear-gradient(var(--c-bg-white), var(--c-bg-white)) padding-box,
      conic-gradient(
        from var(--construct-border-angle),
        #dfe7e8 0deg,
        #dfe7e8 260deg,
        #46afb8 290deg,
        #d9a439 320deg,
        #dfe7e8 350deg,
        #dfe7e8 360deg
      ) border-box !important;
  }
  body.vscode-dark .construct-input-streaming,
  body.vscode-high-contrast .construct-input-streaming {
    background:
      linear-gradient(var(--c-bg-white), var(--c-bg-white)) padding-box,
      conic-gradient(
        from var(--construct-border-angle),
        #2a3137 0deg,
        #2a3137 260deg,
        #46afb8 290deg,
        #d9a439 320deg,
        #2a3137 350deg,
        #2a3137 360deg
      ) border-box !important;
  }

`;
