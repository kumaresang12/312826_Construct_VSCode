/**
 * Shared constants and helpers for chat view and panel providers.
 *
 * @module services/chat/utils
 */

import * as vscode from 'vscode';
import type { ChatTool } from '../../chat/types';
import { collectNamesFromTools } from '../../util/tools';

/** Default panel title before first message. */
export const DEFAULT_PANEL_TITLE = vscode.l10n.t('New Chat');

/** Max length for title derived from first user message. */
export const TITLE_TRUNCATE_LEN = 40;

/** Suffix appended when title is truncated. */
export const TRUNCATE_SUFFIX = '...';

/** Valid elicitation actions from the webview. */
const ELICITATION_ACTIONS = ['accept', 'decline', 'cancel'] as const;

/** Session picker description for the currently active session. */
export const ACTIVE_SESSION_DESCRIPTION = vscode.l10n.t('active');

export type ElicitationAction = (typeof ELICITATION_ACTIONS)[number];

/**
 * Validates and narrows elicitation action from webview message.
 *
 * @param value - Raw value from postMessage
 * @returns Valid action ("accept" | "decline" | "cancel"), or "cancel" as safe fallback for invalid input
 */
export function parseElicitationAction(value: unknown): ElicitationAction {
  return typeof value === 'string' && (ELICITATION_ACTIONS as readonly string[]).includes(value)
    ? (value as ElicitationAction)
    : 'cancel';
}

/**
 * Trims and truncates a string for use as a panel tab title.
 *
 * @param s - Raw string (e.g. first user message)
 * @returns Trimmed string, truncated with suffix if over TITLE_TRUNCATE_LEN
 */
export function truncateForTitle(s: string): string {
  const trimmed = s.trim();
  if (trimmed.length <= TITLE_TRUNCATE_LEN) {
    return trimmed;
  }
  return trimmed.slice(0, TITLE_TRUNCATE_LEN - TRUNCATE_SUFFIX.length) + TRUNCATE_SUFFIX;
}

/**
 * Formats a date as a short datetime string (YYYY-MM-DD HH:MM).
 *
 * @param date - Date object or ISO string
 * @returns Formatted datetime string
 */
export function formatShortDateTime(date: Date | string): string {
  const d = typeof date === 'string' ? new Date(date) : date;
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  const hour = String(d.getHours()).padStart(2, '0');
  const minute = String(d.getMinutes()).padStart(2, '0');
  return `${year}-${month}-${day} ${hour}:${minute}`;
}

/**
 * Formats a date as a human-readable relative time (e.g., "2h ago", "1d ago").
 *
 * @param date - Date object or ISO string
 * @returns Relative time string
 */
export function formatRelativeTime(date: Date | string): string {
  const d = typeof date === 'string' ? new Date(date) : date;
  const now = new Date();
  const diffMs = now.getTime() - d.getTime();
  const diffSec = Math.floor(diffMs / 1000);
  const diffMin = Math.floor(diffSec / 60);
  const diffHour = Math.floor(diffMin / 60);
  const diffDay = Math.floor(diffHour / 24);

  if (diffSec < 60) {
    return 'now';
  }
  if (diffMin < 60) {
    return `${diffMin}m ago`;
  }
  if (diffHour < 24) {
    return `${diffHour}h ago`;
  }
  if (diffDay < 30) {
    return `${diffDay}d ago`;
  }
  return formatShortDateTime(d);
}

/**
 * Gets the short form of a UUID (first 8 characters).
 *
 * @param uuid - Full UUID string
 * @returns First 8 characters
 */
export function getShortId(uuid: string): string {
  return uuid.slice(0, 8);
}

/**
 * Type guard: tool has a string `name` property.
 *
 * @param tool - ChatTool instance to inspect
 * @returns `true` when `tool.name` is a string
 */
export function hasToolName(tool: ChatTool): tool is ChatTool & { name: string } {
  return 'name' in tool && typeof (tool as { name?: unknown }).name === 'string';
}

/**
 * Extracts tool names from a ChatTool array into a set for fast lookup.
 *
 * @param tools - Array of ChatTool instances (some may lack a `name`)
 * @returns Set of tool name strings
 */
export function collectToolNames(tools: ChatTool[]): Set<string> {
  return collectNamesFromTools(tools.filter(hasToolName));
}
