/**
 * Native VS Code UI renderer for elicitation requests.
 *
 * Replaces the webview ElicitationForm with VS Code's own QuickPick (for
 * multi-select option lists) and InputBox (for free-text fields), so the
 * user is prompted entirely through VS Code's standard chrome — no webview
 * involvement required.
 *
 * Schema conventions (produced by the `clarify` tool):
 *   - `selections`      – array field whose `items.anyOf` entries carry the
 *                         option labels/values → rendered as a canPickMany
 *                         QuickPick.
 *   - `additionalInput` – optional string field for free-text context →
 *                         rendered as an InputBox.
 *   - `response`        – fallback single string field (MCP / legacy schema)
 *                         → rendered as a plain InputBox.
 *
 * @module views/chat/native-elicitation
 */

import * as vscode from 'vscode';
import type { ElicitResult } from '@modelcontextprotocol/sdk/types.js';
import type { ElicitationRequestParams } from '../../tools/types';

/** QuickPickItem extended with the machine-readable option value. */
interface OptionItem extends vscode.QuickPickItem {
  value: string;
}

/**
 * Extracts option items from a `selections` JSON Schema field.
 *
 * The `clarify` tool encodes options as:
 * ```json
 * { "items": { "anyOf": [{ "const": "<value>", "title": "<label>" }, …] } }
 * ```
 *
 * @param field - The `selections` property from the JSON Schema
 * @returns QuickPick items, or an empty array when the structure is absent
 */
function extractOptionItems(field: Record<string, unknown>): OptionItem[] {
  const items = field['items'] as Record<string, unknown> | undefined;
  const anyOf = items?.['anyOf'] as Array<{ const: string; title: string }> | undefined;
  if (!anyOf?.length) {
    return [];
  }
  return anyOf.map((o) => ({ label: o.title, value: o.const }));
}

/**
 * Shows the elicitation request using VS Code native UI:
 *
 * 1. If the schema has a `selections` field, a canPickMany QuickPick is shown.
 * 2. If the schema has an `additionalInput` field, an InputBox follows.
 * 3. If neither exists (fallback / legacy schema), a plain InputBox is shown.
 *
 * Pressing **Escape** on the QuickPick → `{ action: 'cancel' }`.
 * Pressing **Escape** on the optional InputBox → accepts with the selections
 * already collected (the field is optional).
 *
 * @param params - Elicitation message and JSON Schema
 * @returns MCP-compatible result with action and optional content
 */
export async function showNativeElicitation(
  params: ElicitationRequestParams,
): Promise<ElicitResult> {
  const { message, requestedSchema } = params;
  const properties = (requestedSchema?.properties ?? {}) as Record<string, Record<string, unknown>>;
  const content: Record<string, string | number | boolean | string[]> = {};

  // ── 1. selections — multi-select QuickPick ────────────────────────────────
  const selectionsField = properties['selections'];
  if (selectionsField) {
    const optionItems = extractOptionItems(selectionsField);
    if (optionItems.length > 0) {
      const title = (selectionsField['title'] as string | undefined) ?? vscode.l10n.t('Select all that apply');
      const picked = await vscode.window.showQuickPick(optionItems, {
        title: message,
        placeHolder: title,
        canPickMany: true,
        ignoreFocusOut: true,
      });

      // Escape / window close → cancel the whole elicitation
      if (picked === undefined) {
        return { action: 'cancel' };
      }

      content['selections'] = picked.map((p) => p.value);
    }
  }

  // ── 2. additionalInput — optional free-text InputBox ─────────────────────
  const additionalField = properties['additionalInput'];
  if (additionalField) {
    const prompt =
      (additionalField['title'] as string | undefined) ??
      vscode.l10n.t('Additional input (optional)');

    const freeText = await vscode.window.showInputBox({
      title: message,
      prompt,
      placeHolder: vscode.l10n.t('Type additional context, or press Enter to skip…'),
      ignoreFocusOut: true,
    });

    // Escape on the *optional* box → accept what was already collected
    if (freeText === undefined) {
      return { action: 'accept', content };
    }
    if (freeText.trim()) {
      content['additionalInput'] = freeText.trim();
    }
  }

  // ── 3. Fallback — plain InputBox for single-field / legacy schemas ────────
  if (!selectionsField && !additionalField) {
    const responseField = properties['response'];
    const prompt =
      (responseField?.['title'] as string | undefined) ?? message;

    const freeText = await vscode.window.showInputBox({
      title: message,
      prompt,
      ignoreFocusOut: true,
    });

    if (freeText === undefined) {
      return { action: 'cancel' };
    }
    content['response'] = freeText;
  }

  return { action: 'accept', content };
}
