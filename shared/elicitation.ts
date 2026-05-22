/**
 * Elicitation schema types shared between extension host and webview.
 *
 * Canonical definition — both sides import from here to stay in sync.
 *
 * @module shared/elicitation
 */

/** JSON Schema shape for elicitation form fields. */
export interface ElicitationSchema {
  type: "object";
  properties: Record<string, Record<string, unknown>>;
  required?: string[];
}
