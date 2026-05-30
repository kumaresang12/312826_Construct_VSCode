/**
 * Conversation store — persistence layer for project-local chat sessions.
 * Reads/writes markdown files under .rai/conversations/<uuid>.md
 *
 * File format:
 *   ---
 *   <YAML frontmatter: ConversationMetadata>
 *   ---
 *
 *   <!-- turn:user ts=<ISO> mode=<mode> -->
 *   <user message text>
 *
 *   <!-- turn:assistant ts=<ISO> model=<model> mode=<mode> -->
 *   <assistant response text>
 *
 * @module services/chat/conversation-store
 */

import * as vscode from 'vscode';
import type { MessageParam } from '../../chat/types';
import {
  CONVERSATION_MD_VERSION,
  CONVERSATIONS_DIR,
  type ConversationLoadResult,
  type ConversationMetadata,
  type RepairAction,
} from './conversation-schema';

/** Frontmatter block regex */
const FRONTMATTER_RE = /^---\n([\s\S]*?)\n---/;

/** ConversationStore — markdown-based disk I/O for project-local sessions. */
export class ConversationStore {
  private readonly conversationsRoot: vscode.Uri;

  constructor(workspaceFolder: vscode.Uri) {
    this.conversationsRoot = vscode.Uri.joinPath(workspaceFolder, CONVERSATIONS_DIR);
  }

  // ---------------------------------------------------------------------------
  // Public API
  // ---------------------------------------------------------------------------

  /**
   * Loads metadata for all sessions by scanning *.md files.
   * Reads frontmatter only — does not parse turns. Fast for picker.
   */
  async loadAllSessions(): Promise<ConversationLoadResult[]> {
    try {
      await vscode.workspace.fs.stat(this.conversationsRoot);
    } catch {
      return [];
    }

    let entries: [string, vscode.FileType][];
    try {
      entries = await vscode.workspace.fs.readDirectory(this.conversationsRoot);
    } catch {
      return [];
    }

    const results: ConversationLoadResult[] = [];
    for (const [name, type] of entries) {
      if (type !== vscode.FileType.File || !name.endsWith('.md')) {
        continue;
      }
      const sessionId = name.slice(0, -3);
      try {
        const result = await this.loadSession(sessionId);
        results.push(result);
      } catch (e) {
        console.error(`[ConversationStore] Failed to load session ${sessionId}:`, e);
      }
    }

    results.sort(
      (a, b) => new Date(b.metadata.updatedAt).getTime() - new Date(a.metadata.updatedAt).getTime()
    );

    return results;
  }

  /**
   * Loads a single session: parses frontmatter + all turn blocks.
   */
  async loadSession(sessionId: string): Promise<ConversationLoadResult> {
    const uri = this.getSessionUri(sessionId);
    const raw = await this.readFile(uri);
    const issues: string[] = [];

    const metadata = this.parseFrontmatter(raw, sessionId, issues);
    const turns = this.parseTurns(raw, issues);

    const messages: MessageParam[] = turns.map((t) => ({
      role: t.role,
      content: t.content,
    }));

    return { metadata, messages, issues };
  }

  /**
   * Saves session metadata. Creates file if new; rewrites frontmatter preserving turns.
   */
  async saveMetadata(sessionId: string, metadata: ConversationMetadata): Promise<void> {
    await this.ensureConversationsDir();
    const uri = this.getSessionUri(sessionId);

    let existingTurnsBlock = '';
    try {
      const raw = await this.readFile(uri);
      existingTurnsBlock = this.extractTurnsBlock(raw);
    } catch {
      // New file
    }

    const content = this.buildFileContent(metadata, existingTurnsBlock);
    await this.atomicWrite(uri, content);
  }

  /**
   * Appends new messages as turn blocks and updates frontmatter.
   * Existing turns are preserved; only net-new messages are appended.
   */
  async appendMessages(
    sessionId: string,
    messages: MessageParam[],
    opts?: { model?: string; mode?: string; journeyIds?: string[] }
  ): Promise<void> {
    await this.ensureConversationsDir();
    const uri = this.getSessionUri(sessionId);

    let metadata: ConversationMetadata | undefined;
    let existingTurnsBlock = '';
    let existingTurnCount = 0;

    try {
      const raw = await this.readFile(uri);
      metadata = this.parseFrontmatter(raw, sessionId, []);
      existingTurnsBlock = this.extractTurnsBlock(raw);
      existingTurnCount = this.parseTurns(raw, []).length;
    } catch {
      // File doesn't exist yet
    }

    const newMessages = messages.slice(existingTurnCount);
    if (newMessages.length === 0 && !opts?.journeyIds?.length) {
      return;
    }

    const now = new Date().toISOString();
    const lastAssistant = [...messages].reverse().find((m) => m.role === 'assistant');
    const lastModel = opts?.model ?? (lastAssistant ? undefined : metadata?.lastModel);

    const updatedMetadata: ConversationMetadata = {
      ...(metadata ?? {
        id: sessionId,
        displayTitle: 'Chat',
        model: opts?.model ?? 'unknown',
        createdAt: now,
      }),
      updatedAt: now,
      messageCount: messages.length,
      ...(lastModel ? { lastModel } : {}),
      journeyIds: opts?.journeyIds ?? metadata?.journeyIds ?? [],
    };

    const newTurnsText = newMessages
      .map((m) => {
        const role = m.role as 'user' | 'assistant';
        const attrs: Record<string, string> = { ts: now };
        if (role === 'assistant' && opts?.model) {
          attrs['model'] = opts.model;
        }
        if (opts?.mode) {
          attrs['mode'] = opts.mode;
        }
        const text = typeof m.content === 'string' ? m.content : JSON.stringify(m.content);
        return `${this.buildTurnMarker(role, attrs)}\n${text}`;
      })
      .join('\n\n');

    const combinedTurnsBlock = existingTurnsBlock
      ? existingTurnsBlock + (newTurnsText ? '\n\n' + newTurnsText : '')
      : newTurnsText;

    const content = this.buildFileContent(updatedMetadata, combinedTurnsBlock);
    await this.atomicWrite(uri, content);
  }

  /**
   * Repairs a session file by re-parsing and rewriting with valid data.
   */
  async repairSession(sessionId: string): Promise<RepairAction[]> {
    const actions: RepairAction[] = [];
    try {
      const result = await this.loadSession(sessionId);
      if (result.issues.length > 0) {
        for (const issue of result.issues) {
          actions.push({ action: `Skipped: ${issue}`, severity: 'warning', target: sessionId });
        }
        await this.saveMetadata(sessionId, result.metadata);
      }
    } catch (e) {
      actions.push({
        action: `Failed to repair: ${String(e)}`,
        severity: 'error',
        target: sessionId,
      });
    }
    return actions;
  }

  // ---------------------------------------------------------------------------
  // Private helpers
  // ---------------------------------------------------------------------------

  private getSessionUri(sessionId: string): vscode.Uri {
    return vscode.Uri.joinPath(this.conversationsRoot, `${sessionId}.md`);
  }

  private async ensureConversationsDir(): Promise<void> {
    try {
      await vscode.workspace.fs.stat(this.conversationsRoot);
    } catch {
      await vscode.workspace.fs.createDirectory(this.conversationsRoot);
    }
  }

  private async readFile(uri: vscode.Uri): Promise<string> {
    const bytes = await vscode.workspace.fs.readFile(uri);
    return Buffer.from(bytes).toString('utf-8');
  }

  private async atomicWrite(uri: vscode.Uri, content: string): Promise<void> {
    const tmpUri = vscode.Uri.file(uri.fsPath + '.tmp');
    const bytes = Buffer.from(content, 'utf-8');
    await vscode.workspace.fs.writeFile(tmpUri, bytes);
    await vscode.workspace.fs.writeFile(uri, bytes);
    try {
      await vscode.workspace.fs.delete(tmpUri);
    } catch {
      // Best-effort cleanup
    }
  }

  private parseFrontmatter(raw: string, sessionId: string, issues: string[]): ConversationMetadata {
    const match = FRONTMATTER_RE.exec(raw);
    if (!match) {
      issues.push('Missing frontmatter');
      return this.defaultMetadata(sessionId);
    }

    const yaml = match[1]!;
    const obj: Record<string, unknown> = {};

    for (const line of yaml.split('\n')) {
      const colon = line.indexOf(':');
      if (colon === -1) {
        continue;
      }
      const key = line.slice(0, colon).trim();
      const rawVal = line.slice(colon + 1).trim();

      if (rawVal.startsWith('[') && rawVal.endsWith(']')) {
        const inner = rawVal.slice(1, -1).trim();
        obj[key] = inner === '' ? [] : inner.split(',').map((s) => s.trim());
      } else if (rawVal === 'true') {
        obj[key] = true;
      } else if (rawVal === 'false') {
        obj[key] = false;
      } else if (rawVal.startsWith('"') && rawVal.endsWith('"')) {
        obj[key] = rawVal.slice(1, -1);
      } else {
        const num = Number(rawVal);
        obj[key] = isNaN(num) || rawVal === '' ? rawVal : num;
      }
    }

    return {
      id: String(obj['id'] ?? sessionId),
      displayTitle: String(obj['title'] ?? obj['displayTitle'] ?? 'Chat'),
      model: String(obj['model'] ?? 'unknown'),
      lastModel: obj['lastModel'] ? String(obj['lastModel']) : undefined,
      defaultMode: obj['defaultMode'] ? String(obj['defaultMode']) : undefined,
      createdAt: String(obj['createdAt'] ?? new Date().toISOString()),
      updatedAt: String(obj['updatedAt'] ?? new Date().toISOString()),
      messageCount: typeof obj['messageCount'] === 'number' ? obj['messageCount'] : 0,
      journeyIds: Array.isArray(obj['journeyIds']) ? (obj['journeyIds'] as string[]) : [],
      hasAttachments: obj['hasAttachments'] === true,
      closed: obj['closed'] === true,
    };
  }

  private parseTurns(
    raw: string,
    issues: string[]
  ): { role: 'user' | 'assistant'; content: string }[] {
    const fmEnd = raw.indexOf('\n---\n', 3);
    const body = fmEnd !== -1 ? raw.slice(fmEnd + 5) : raw;

    const positions: {
      index: number;
      end: number;
      role: 'user' | 'assistant';
      attrsStr: string;
    }[] = [];
    const markerRe = /<!--\s*turn:(user|assistant)((?:\s+[\w]+=\S+)*)\s*-->/g;
    let match: RegExpExecArray | null;

    while ((match = markerRe.exec(body)) !== null) {
      positions.push({
        index: match.index,
        end: match.index + match[0].length,
        role: match[1] as 'user' | 'assistant',
        attrsStr: match[2] ?? '',
      });
    }

    return positions.map((pos, i) => {
      const nextStart = positions[i + 1]?.index ?? body.length;
      const content = body.slice(pos.end, nextStart).trim();
      return { role: pos.role, content };
    });
  }

  private extractTurnsBlock(raw: string): string {
    const fmEnd = raw.indexOf('\n---\n', 3);
    if (fmEnd === -1) {
      return '';
    }
    return raw.slice(fmEnd + 5).trimStart();
  }

  private buildTurnMarker(role: 'user' | 'assistant', attrs: Record<string, string>): string {
    const attrsStr = Object.entries(attrs)
      .map(([k, v]) => `${k}=${v}`)
      .join(' ');
    return `<!-- turn:${role}${attrsStr ? ' ' + attrsStr : ''} -->`;
  }

  private serializeFrontmatter(meta: ConversationMetadata): string {
    const journeyIds = meta.journeyIds ?? [];
    const lines = [
      `id: ${meta.id}`,
      `title: "${meta.displayTitle.replace(/"/g, '\\"')}"`,
      `model: ${meta.model}`,
    ];
    if (meta.lastModel) {
      lines.push(`lastModel: ${meta.lastModel}`);
    }
    if (meta.defaultMode) {
      lines.push(`defaultMode: ${meta.defaultMode}`);
    }
    lines.push(
      `createdAt: ${meta.createdAt}`,
      `updatedAt: ${meta.updatedAt}`,
      `messageCount: ${meta.messageCount}`,
      `journeyIds: [${journeyIds.join(', ')}]`
    );
    if (meta.hasAttachments) {
      lines.push(`hasAttachments: true`);
    }
    if (meta.closed) {
      lines.push(`closed: true`);
    }
    lines.push(`schemaVersion: ${CONVERSATION_MD_VERSION}`);
    return lines.join('\n');
  }

  private buildFileContent(meta: ConversationMetadata, turnsBlock: string): string {
    const fm = this.serializeFrontmatter(meta);
    const body = turnsBlock ? `\n${turnsBlock}\n` : '\n';
    return `---\n${fm}\n---\n${body}`;
  }

  private defaultMetadata(sessionId: string): ConversationMetadata {
    const now = new Date().toISOString();
    return {
      id: sessionId,
      displayTitle: 'Chat',
      model: 'unknown',
      createdAt: now,
      updatedAt: now,
      messageCount: 0,
      journeyIds: [],
    };
  }
}
