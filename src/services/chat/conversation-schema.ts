/**
 * Conversation persistence schema and types.
 * Defines the on-disk contract for project-local chat storage under .rai/conversations/
 *
 * Format: one Markdown file per session at .rai/conversations/<uuid>.md
 * Frontmatter (YAML between --- fences) holds machine-readable metadata.
 * Turn blocks use HTML comment markers: <!-- turn:<role> key=val ... -->
 *
 * @module services/chat/conversation-schema
 */

import type { MessageParam } from '../../chat/types';

/** Current markdown schema version. */
export const CONVERSATION_MD_VERSION = '1';

/** Root directory for all conversation files. */
export const CONVERSATIONS_DIR = '.rai/conversations';

/** Session-level metadata stored in YAML frontmatter. */
export interface ConversationMetadata {
  /** Unique session ID (UUID v4). */
  id: string;

  /** Display title (auto-truncated from first user message). */
  displayTitle: string;

  /** Model ID at session creation. */
  model: string;

  /** Model ID used on the most recent turn (may differ from model if user switched). */
  lastModel?: string;

  /** Default interaction mode for this session (e.g. 'journey-builder'). */
  defaultMode?: string;

  /** ISO 8601 creation timestamp. */
  createdAt: string;

  /** ISO 8601 last-modified timestamp. */
  updatedAt: string;

  /** Total completed turn count (user+assistant pairs). */
  messageCount: number;

  /** Workflow/Journey IDs produced in this session. */
  journeyIds?: string[];

  /** Whether any file attachments are referenced in this session. */
  hasAttachments?: boolean;

  /** Whether session was explicitly closed by user. */
  closed?: boolean;
}

/** Parsed turn block from a conversation markdown file. */
export interface ParsedTurn {
  /** 'user' | 'assistant' */
  role: 'user' | 'assistant';

  /** Turn text content. */
  content: string;

  /** ISO 8601 timestamp from the turn marker. */
  ts?: string;

  /** Model used for this turn (assistant turns only; undefined if not recorded). */
  model?: string;

  /** Interaction mode at time of this turn. */
  mode?: string;

  /** File attachment paths referenced in this turn. */
  attachments?: string[];
}

/** Load result after reading a conversation markdown file from disk. */
export interface ConversationLoadResult {
  /** Session metadata parsed from frontmatter. */
  metadata: ConversationMetadata;

  /** Reconstructed message history compatible with Anthropic MessageParam (for model continuation). */
  messages: MessageParam[];

  /** Whether load succeeded fully or has recoverable issues. */
  issues: string[];
}

/** Repair action applied to a corrupt or incomplete file. */
export interface RepairAction {
  /** Description of what was fixed. */
  action: string;

  /** Severity: 'info' | 'warning' | 'error'. */
  severity: 'info' | 'warning' | 'error';

  /** File or aspect that was repaired. */
  target: string;
}
