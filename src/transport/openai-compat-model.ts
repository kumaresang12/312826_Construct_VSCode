/**
 * OpenAI-compatible model port for the v1 Integration Hub (Journey Builder).
 *
 * The v1 IH exposes an OpenAI-format streaming endpoint at
 * POST /v1/chat/completions — not the Anthropic /v1/messages endpoint.
 * This module implements ModelPort using that protocol.
 *
 * SSE events emitted by the v1 IH:
 *   {"type":"content","content":"..."} → textDelta
 *   {"type":"reasoning_content","content":"..."} → thinkingDelta
 *   All other event types (stream_start, stream_end, executing_*, etc.) are ignored.
 *   "data: [DONE]" terminates the stream.
 *
 * @module transport/openai-compat-model
 */

import type { ModelPort } from '../brain/ports';
import type { AssistantContent } from '../brain/types';

const CHAT_COMPLETIONS_PATH = '/v1/chat/completions/stream';

/** Parsed chunk from a single SSE data line. */
interface ContextGatheringField {
  name: string;
  fieldType: 'MULTI_SELECT' | 'TEXT' | string;
  label: string;
  options: Array<{ value: string; label: string }>;
}

type SSEChunk =
  | { kind: 'text'; text: string }
  | { kind: 'thinking'; text: string }
  | { kind: 'thinkingStatus'; text: string }
  | {
      kind: 'journeyLifecycle';
      eventStatus: string;
      eventMessage: string;
      data: Record<string, unknown>;
    }
  | { kind: 'executionPayloadReady'; workflowId: string; executionPayload: Record<string, unknown>; planVersion?: number; planVersionCount?: number }
  | { kind: 'contextGathering'; fields: ContextGatheringField[] }
  | { kind: 'stepCompleted'; stepNumber: number; output: string }
  | { kind: 'stepStarted'; stepNumber: number; stepName?: string }
  | { kind: 'gwpPlannerOutput'; markdown: string; specFiles: Record<string, string>; plan: unknown }
  | { kind: 'gwpCodegenOutput'; files: Record<string, string> }
  | { kind: 'gwpBuilderOutput'; logFile: { path: string; content: string } | null; deployedUrl?: string; status?: string }
  | { kind: 'gwpTesterOutput'; logFile: { path: string; content: string } | null; passed?: boolean; summary?: string; status?: string }
  | {
      kind: 'workspaceAction';
      action: 'clone_repo' | 'scan_workspace';
      workflowId: string;
      /** Present only when action === 'clone_repo'. */
      url?: string;
    };

/**
 * Converts canvas session messages (Anthropic format) to OpenAI message array.
 * Injects `system` as the first message when provided.
 *
 * Handles assistant content that may be an array of text blocks (Anthropic shape)
 * by concatenating the text blocks into a single string.
 */
function toOpenAIMessages(messages: readonly unknown[], system: string | undefined): unknown[] {
  const out: unknown[] = [];
  if (system) {
    out.push({ role: 'system', content: system });
  }
  for (const m of messages) {
    const msg = m as { role: string; content: unknown };
    let content: string;
    if (Array.isArray(msg.content)) {
      content = (msg.content as unknown[])
        .filter(
          (b): b is { type: string; text: string } =>
            typeof b === 'object' && b !== null && (b as Record<string, unknown>).type === 'text'
        )
        .map((b) => b.text)
        .join('');
    } else {
      content = String(msg.content ?? '');
    }
    out.push({ role: msg.role, content });
  }
  return out;
}

/**
 * Shape of a context-gathering form embedded in the LLM text stream.
 * Produced by journey_builder.md prompt → extracted by form_metadata_extractor.py
 * and sometimes passed through as raw content text.
 */
interface EmbeddedFormPayload {
  question: string;
  options: Array<{ value: string; label: string } | string>;
  freeTextLabel?: string;
}

interface EmbeddedExecutionPayload {
  workflowId: string;
  executionPayload: Record<string, unknown>;
}

/**
 * Scans accumulated text for embedded JSON forms (```json … ```) that match the
 * context-gathering shape { question, options, freeTextLabel? }.
 *
 * Returns a contextGathering SSEChunk when found, plus the text with the code
 * fence block stripped out so it is not rendered as raw JSON in the chat.
 */
function extractEmbeddedForm(text: string): { chunk: SSEChunk; cleaned: string } | null {
  // First try: code fences (```json ... ```)
  const fenceRe = /```(?:json)?\s*\n?([\s\S]*?)```/gi;
  let match: RegExpExecArray | null;
  while ((match = fenceRe.exec(text)) !== null) {
    const result = tryParseFormJson(match[1].trim());
    if (result) {
      const cleaned =
        text.slice(0, match.index).trimEnd() + text.slice(match.index + match[0].length);
      return { chunk: { kind: 'contextGathering', fields: result }, cleaned };
    }
  }

  // Second try: raw JSON object without code fences
  // Look for { "question": ... } pattern that may appear inline
  const rawJsonRe =
    /\{\s*"question"\s*:\s*"[^"]*"[\s\S]*?"options"\s*:\s*\[[\s\S]*?\]\s*(?:,\s*"freeTextLabel"\s*:\s*"[^"]*")?\s*\}/g;
  while ((match = rawJsonRe.exec(text)) !== null) {
    const result = tryParseFormJson(match[0]);
    if (result) {
      const cleaned =
        text.slice(0, match.index).trimEnd() + text.slice(match.index + match[0].length);
      return { chunk: { kind: 'contextGathering', fields: result }, cleaned };
    }
  }

  return null;
}

function tryParseExecutionPayloadJson(jsonText: string): EmbeddedExecutionPayload | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    return null;
  }

  if (!isRecord(parsed)) {
    return null;
  }

  // Shape A: { workflow_id, execution_payload }
  if (isRecord(parsed.execution_payload)) {
    if (typeof parsed.workflow_id !== 'string' || parsed.workflow_id.length === 0) {
      console.warn('[Canvas] Backend sent embedded execution_payload without workflow_id. Ignoring embedded payload (will use SSE event instead). Payload keys:', Object.keys(parsed));
      // Return null to skip this embedded payload - proper SSE event should provide it
      return null;
    }
    return { workflowId: parsed.workflow_id, executionPayload: parsed.execution_payload };
  }

  // Shape B: { workflow_id, matches, ... } (payload itself)
  if (Array.isArray(parsed.matches)) {
    if (typeof parsed.workflow_id !== 'string' || parsed.workflow_id.length === 0) {
      console.warn('[Canvas] Backend sent embedded execution payload without workflow_id. Ignoring embedded payload (will use SSE event instead). Payload keys:', Object.keys(parsed));
      // Return null to skip this embedded payload - proper SSE event should provide it
      return null;
    }
    return { workflowId: parsed.workflow_id, executionPayload: parsed };
  }

  // Shape C: { workflow_id, indicative_journey }
  if (isRecord(parsed.indicative_journey)) {
    if (typeof parsed.workflow_id !== 'string' || parsed.workflow_id.length === 0) {
      console.warn('[Canvas] Backend sent embedded indicative_journey without workflow_id. Ignoring embedded payload (will use SSE event instead). Payload keys:', Object.keys(parsed));
      // Return null to skip this embedded payload - proper SSE event should provide it
      return null;
    }
    return { workflowId: parsed.workflow_id, executionPayload: parsed.indicative_journey };
  }

  return null;
}

/**
 * Extracts embedded execution payload JSON that may be streamed as text/comments.
 * Returns an executionPayloadReady chunk and cleaned text when detected.
 */
function extractEmbeddedExecutionPayload(
  text: string
): { chunk: SSEChunk; cleaned: string } | null {
  // First: HTML comments (backend sometimes appends <!-- EXECUTION_PAYLOAD ... -->)
  const commentRe = /<!--[\s\S]*?-->/gi;
  let match: RegExpExecArray | null;
  while ((match = commentRe.exec(text)) !== null) {
    const commentText = match[0];

    // Look for JSON fence inside comment
    const fenceInCommentRe = /```(?:json)?\s*\n?([\s\S]*?)```/i;
    const fenced = fenceInCommentRe.exec(commentText);
    if (fenced) {
      const payload = tryParseExecutionPayloadJson(fenced[1].trim());
      if (payload) {
        const cleaned = text.slice(0, match.index) + text.slice(match.index + match[0].length);
        return {
          chunk: {
            kind: 'executionPayloadReady',
            workflowId: payload.workflowId,
            executionPayload: payload.executionPayload,
          },
          cleaned,
        };
      }
    }
  }

  // Second: plain code-fenced JSON in text
  const fenceRe = /```(?:json)?\s*\n?([\s\S]*?)```/gi;
  while ((match = fenceRe.exec(text)) !== null) {
    const payload = tryParseExecutionPayloadJson(match[1].trim());
    if (payload) {
      const cleaned = text.slice(0, match.index) + text.slice(match.index + match[0].length);
      return {
        chunk: {
          kind: 'executionPayloadReady',
          workflowId: payload.workflowId,
          executionPayload: payload.executionPayload,
        },
        cleaned,
      };
    }
  }

  return null;
}

const MACHINE_STEP_KEYS = ['Step No.', 'Step N', 'Phase', 'Step Name', 'Pre-Requisite'];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isMachinePayloadObject(value: unknown): boolean {
  if (!isRecord(value)) {
    return false;
  }

  const keys = Object.keys(value);
  if (keys.includes('execution_payload') || keys.includes('indicative_journey')) {
    return true;
  }
  if (keys.includes('workflow_id') && keys.includes('matches')) {
    return true;
  }
  if (keys.includes('__raw_dict_str') && keys.includes('steps')) {
    return true;
  }
  if (keys.includes('steps') && keys.includes('phases')) {
    return true;
  }

  return false;
}

function isMachineStepArray(value: unknown): boolean {
  if (!Array.isArray(value) || value.length === 0) {
    return false;
  }

  let matchedRows = 0;
  for (const row of value) {
    if (!isRecord(row)) {
      continue;
    }
    const rowKeys = Object.keys(row);
    const matchedKeyCount = MACHINE_STEP_KEYS.filter((k) => rowKeys.includes(k)).length;
    if (matchedKeyCount >= 3) {
      matchedRows += 1;
    }
  }

  return matchedRows > 0;
}

/**
 * Defensive sanitizer that strips internal machine payload JSON that has leaked into user text.
 *
 * Handles patterns:
 * - HTML comments (may contain embedded payloads)
 * - JSON code fences with execution payload signatures
 * - Raw JSON objects with machine field names
 *
 * Conservative approach: only strips when high-confidence match on field signatures.
 * Preserves legitimate markdown, code examples, and normal prose.
 *
 * @param text - Accumulated assistant text potentially containing payload leaks
 * @returns Cleaned text with machine payloads removed
 */
function stripPayloadLeaks(text: string): string {
  let result = text;

  // Strip HTML comments (backend may embed <!-- EXECUTION_PAYLOAD ... -->)
  // These won't render in HTML but shouldn't be in user-visible text
  result = result.replace(/<!--[\s\S]*?-->/g, '');

  // Strip JSON code fences that contain execution payload signatures
  // Pattern: ```json { "workflow_id": ... , "matches": [ ... ] } ```
  // or similar structures that indicate machine-generated payload
  result = result.replace(/```(?:json)?\s*\n?([\s\S]*?)```/g, (fullMatch, content) => {
    const trimmed = content.trim();

    // Only examine if it looks like JSON
    if (!trimmed.startsWith('{') || !trimmed.endsWith('}')) {
      return fullMatch;
    }

    try {
      // Validate it's actually JSON
      JSON.parse(trimmed);

      const parsed = JSON.parse(trimmed);
      if (isMachinePayloadObject(parsed) || isMachineStepArray(parsed)) {
        // High confidence this is machine-generated payload — strip it
        return '';
      }
    } catch {
      // Not valid JSON — keep as-is
    }

    return fullMatch;
  });

  // Strip raw machine payload arrays (not fenced) like:
  // [ { "Step No.": "Step: 1", "Phase": "...", ... } ]
  result = result.replace(/\[\s*\{[\s\S]*?\}\s*\]/g, (fullMatch) => {
    try {
      const parsed = JSON.parse(fullMatch);
      if (isMachineStepArray(parsed) || isMachinePayloadObject(parsed)) {
        return '';
      }
    } catch {
      // Keep non-JSON array-like prose/code unchanged.
    }
    return fullMatch;
  });

  // Strip raw machine payload objects (not fenced) when signatures are clear.
  result = result.replace(/\{[\s\S]*?\}/g, (fullMatch) => {
    try {
      const parsed = JSON.parse(fullMatch);
      if (isMachinePayloadObject(parsed)) {
        return '';
      }
    } catch {
      // Keep non-JSON object-like prose/code unchanged.
    }
    return fullMatch;
  });

  // Signature-based truncation: if machine payload starts mid-stream,
  // cut text from first signature onward even when JSON is incomplete.
  const signatures = [
    /\[\s*\{\s*"Step (?:No\.|N)"\s*:/g,
    /"workflow_id"\s*:\s*"/g,
    /"execution_payload"\s*:/g,
    /"indicative_journey"\s*:/g,
    /"__raw_dict_str"\s*:/g,
  ];
  let cutAt = -1;
  for (const re of signatures) {
    const m = re.exec(result);
    if (m && (cutAt === -1 || m.index < cutAt)) {
      cutAt = m.index;
    }
  }
  if (cutAt !== -1) {
    result = result.slice(0, cutAt);
  }

  // Remove trailing incomplete markdown/json fragments left after truncation,
  // e.g. "```json\n[\n{" which renders as an empty gray code block.
  const fenceCount = (result.match(/```/g) ?? []).length;
  if (fenceCount % 2 === 1) {
    const lastFence = result.lastIndexOf('```');
    if (lastFence !== -1) {
      result = result.slice(0, lastFence);
    }
  }

  // Drop dangling trailing opener-only lines from leaked payload fragments.
  result = result.replace(/(?:\n[ \t]*[\[\{][ \t]*)+$/g, '');
  result = result.replace(/\n[ \t]*```(?:json)?[ \t]*$/g, '');

  // Clean up orphaned whitespace
  result = result.trimEnd();

  return result;
}

/**
 * Attempts to parse JSON text as a context-gathering form payload.
 * Returns the fields array if successful, null otherwise.
 */
function tryParseFormJson(jsonText: string): ContextGatheringField[] | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    return null;
  }
  if (
    typeof parsed !== 'object' ||
    parsed === null ||
    !('question' in parsed) ||
    !Array.isArray((parsed as Record<string, unknown>).options)
  ) {
    return null;
  }
  const form = parsed as EmbeddedFormPayload;
  const fields: ContextGatheringField[] = [];

  // Primary field: the multi-select question + options
  fields.push({
    name: 'question',
    fieldType: 'MULTI_SELECT',
    label: form.question,
    options: (form.options as Array<{ value: string; label: string } | string>).map((o, i) => {
      if (typeof o === 'string') {
        return { value: String(i), label: o };
      }
      return {
        value: typeof o.value === 'string' ? o.value : String(i),
        label: typeof o.label === 'string' ? o.label : String(o),
      };
    }),
  });

  // Optional free-text field
  if (form.freeTextLabel && form.freeTextLabel.trim()) {
    fields.push({
      name: 'freeTextLabel',
      fieldType: 'TEXT',
      label: form.freeTextLabel.trim(),
      options: [],
    });
  }

  return fields;
}

/**
 * Parses a raw SSE data string (after stripping `"data: "` prefix).
 * Returns a typed chunk or null when the line should be ignored.
 */
function parseSSEData(raw: string): SSEChunk | null {
  if (raw === '[DONE]') {
    return null;
  }
  try {
    const event = JSON.parse(raw) as Record<string, unknown>;

    // IH v3 flat event envelope: { type:"event", eventName, eventStatus, eventMessage, data }
    if (event.type === 'event' && typeof event.eventName === 'string') {
      if (event.eventName === 'agent_activity') {
        const eventMessage = typeof event.eventMessage === 'string' ? event.eventMessage : '';
        const dataObj =
          typeof event.data === 'object' && event.data !== null
            ? (event.data as Record<string, unknown>)
            : {};

        // workspace_action can be embedded in:
        //   1. data.workspace_action  (preferred, nested inside data)
        //   2. event.workspace_action (top-level sibling of data)
        //   3. eventMessage alone — "Cloning Repository" / "Resolving Workspace"
        //      with no explicit workspace_action object (derive action from message)
        const isWorkspaceEvent =
          eventMessage === 'Cloning Repository' || eventMessage === 'Resolving Workspace';

        const waRaw =
          (typeof dataObj.workspace_action === 'object' && dataObj.workspace_action !== null
            ? dataObj.workspace_action
            : null) ??
          (typeof event.workspace_action === 'object' && event.workspace_action !== null
            ? event.workspace_action
            : null);

        if (isWorkspaceEvent) {
          // Derive action from the workspace_action object if present, else from eventMessage.
          let action: 'clone_repo' | 'scan_workspace' | null = null;
          let workflowId = '';
          let url: string | undefined;

          if (waRaw) {
            const wa = waRaw as Record<string, unknown>;
            action =
              wa.action === 'clone_repo' || wa.action === 'scan_workspace'
                ? (wa.action as 'clone_repo' | 'scan_workspace')
                : null;
            workflowId = typeof wa.workflow_id === 'string' ? wa.workflow_id : '';
            url = typeof wa.url === 'string' ? wa.url : undefined;
          }

          // Fallback: infer action from eventMessage when no workspace_action object
          if (!action) {
            action =
              eventMessage === 'Cloning Repository' ? 'clone_repo' : 'scan_workspace';
            workflowId =
              typeof dataObj.workflow_id === 'string'
                ? dataObj.workflow_id
                : typeof event.workflow_id === 'string'
                  ? (event.workflow_id as string)
                  : '';
          }

          console.log(
            '[Canvas] SSE workspace_action (embedded in agent_activity) received. action:',
            action,
            'workflow_id:',
            workflowId
          );
          return { kind: 'workspaceAction', action, workflowId, url };
        }

        return {
          kind: 'journeyLifecycle',
          eventStatus: typeof event.eventStatus === 'string' ? event.eventStatus : '',
          eventMessage,
          data: dataObj,
        };
      }
      if (
        (event.eventName === 'execution_payload_ready' ||
          event.eventName === 'indicative_journey_ready') &&
        typeof event.data === 'object' &&
        event.data !== null
      ) {
        const d = event.data as Record<string, unknown>;
        
        // Require valid workflow_id from backend
        if (typeof d.workflow_id !== 'string' || d.workflow_id.length === 0) {
          throw new Error(`Backend must provide a valid workflow_id in ${event.eventName} event`);
        }
        
        const payload =
          (isRecord(d.execution_payload) ? d.execution_payload : undefined) ??
          (isRecord(d.indicative_journey) ? d.indicative_journey : undefined) ??
          (Array.isArray(d.matches) ? d : undefined) ??
          {};
        const planVersion = typeof d.plan_version === 'number' ? d.plan_version : undefined;
        const planVersionCount = typeof d.plan_version_count === 'number' ? d.plan_version_count : undefined;
        return {
          kind: 'executionPayloadReady',
          workflowId: d.workflow_id,
          executionPayload: payload,
          planVersion,
          planVersionCount,
        };
      }

      // Step lifecycle events: { type:"event", eventName:"step_lifecycle", eventStatus:"started"|"completed", ... }
      if (event.eventName === 'step_lifecycle' && (event.eventStatus === 'started' || event.eventStatus === 'step_started')) {
        const dataObj =
          typeof event.data === 'object' && event.data !== null
            ? (event.data as Record<string, unknown>)
            : null;
        const stepName =
          dataObj && typeof dataObj.step_name === 'string' ? dataObj.step_name : undefined;
        let stepNum: number | null = null;
        if (dataObj) {
          if (typeof dataObj.step_number === 'number') {
            stepNum = dataObj.step_number;
          } else if (typeof dataObj.step_number === 'string') {
            const m = String(dataObj.step_number).match(/\d+/);
            if (m) { stepNum = parseInt(m[0], 10); }
          }
        }
        if (stepNum !== null) {
          return { kind: 'stepStarted', stepNumber: stepNum, stepName };
        }
      }

      if (event.eventName === 'step_lifecycle' && event.eventStatus === 'completed') {
        // Get output from step_output, result.output, or data.output
        const stepOutput = typeof event.step_output === 'string' ? event.step_output : null;
        const resultObj =
          typeof event.result === 'object' && event.result !== null
            ? (event.result as Record<string, unknown>)
            : null;
        const resultOutput =
          resultObj && typeof resultObj.output === 'string' ? resultObj.output : null;
        const dataObj =
          typeof event.data === 'object' && event.data !== null
            ? (event.data as Record<string, unknown>)
            : null;
        const dataOutput = dataObj && typeof dataObj.output === 'string' ? dataObj.output : null;
        const output = stepOutput ?? resultOutput ?? dataOutput;

        // Get step number from step.step_number or data.step_number
        // NOTE: step_number can be a string like "Step: 1" or a number
        const stepObj =
          typeof event.step === 'object' && event.step !== null
            ? (event.step as Record<string, unknown>)
            : null;
        let stepNum: number | null = null;

        // Try step.step_number first
        if (stepObj && typeof stepObj.step_number === 'number') {
          stepNum = stepObj.step_number;
        } else if (stepObj && typeof stepObj.step_number === 'string') {
          const m = String(stepObj.step_number).match(/\d+/);
          if (m) {
            stepNum = parseInt(m[0], 10);
          }
        }

        // Try data.step_number if not found
        if (stepNum === null && dataObj) {
          if (typeof dataObj.step_number === 'number') {
            stepNum = dataObj.step_number;
          } else if (typeof dataObj.step_number === 'string') {
            const m = String(dataObj.step_number).match(/\d+/);
            if (m) {
              stepNum = parseInt(m[0], 10);
            }
          }
        }

        if (stepNum !== null) {
          // output may be empty for GWP agents (output already arrived via gwp_*_output events);
          // still emit so onStepCompleted can update board activity status to 'completed'.
          return { kind: 'stepCompleted', stepNumber: stepNum, output: output ?? '' };
        }
      }

      // Other named events (planning_approved, stream_end, ppt_*, etc.) — ignore
      // Exception: workspace_action may arrive via this envelope.
      if (event.eventName === 'workspace_action' && typeof event.data === 'object' && event.data !== null) {
        const d = event.data as Record<string, unknown>;
        const action =
          d.action === 'clone_repo' || d.action === 'scan_workspace'
            ? (d.action as 'clone_repo' | 'scan_workspace')
            : null;
        if (action) {
          const workflowId = typeof d.workflow_id === 'string' ? d.workflow_id : '';
          console.log('[Canvas] SSE workspace_action (v3 envelope) received. action:', action, 'workflow_id:', workflowId);
          return {
            kind: 'workspaceAction',
            action,
            workflowId,
            url: typeof d.url === 'string' ? d.url : undefined,
          };
        }
      }
      return null;
    }

    // GWP codegen output: { event: "gwp_codegen_output", data: { files: { ... } } }
    if (typeof event.event === 'string' && event.event === 'gwp_codegen_output') {
      const d = typeof event.data === 'object' && event.data !== null
        ? (event.data as Record<string, unknown>)
        : {};
      const files = typeof d.files === 'object' && d.files !== null
        ? (d.files as Record<string, string>)
        : {};
      return { kind: 'gwpCodegenOutput', files };
    }

    // GWP builder output: { event: "gwp_builder_output", data: { logFile, deployedUrl, status, ... } }
    if (typeof event.event === 'string' && event.event === 'gwp_builder_output') {
      const d = typeof event.data === 'object' && event.data !== null
        ? (event.data as Record<string, unknown>)
        : {};
      const logFileRaw = typeof d.logFile === 'object' && d.logFile !== null
        ? (d.logFile as Record<string, unknown>)
        : null;
      const logFile = logFileRaw && typeof logFileRaw.path === 'string' && typeof logFileRaw.content === 'string'
        ? { path: logFileRaw.path, content: logFileRaw.content }
        : null;
      return {
        kind: 'gwpBuilderOutput',
        logFile,
        deployedUrl: typeof d.deployedUrl === 'string' ? d.deployedUrl : undefined,
        status: typeof d.status === 'string' ? d.status : undefined,
      };
    }

    // GWP tester output: { event: "gwp_tester_output", data: { logFile, passed, summary, status, ... } }
    if (typeof event.event === 'string' && event.event === 'gwp_tester_output') {
      const d = typeof event.data === 'object' && event.data !== null
        ? (event.data as Record<string, unknown>)
        : {};
      const logFileRaw = typeof d.logFile === 'object' && d.logFile !== null
        ? (d.logFile as Record<string, unknown>)
        : null;
      const logFile = logFileRaw && typeof logFileRaw.path === 'string' && typeof logFileRaw.content === 'string'
        ? { path: logFileRaw.path, content: logFileRaw.content }
        : null;
      return {
        kind: 'gwpTesterOutput',
        logFile,
        passed: typeof d.passed === 'boolean' ? d.passed : undefined,
        summary: typeof d.summary === 'string' ? d.summary : undefined,
        status: typeof d.status === 'string' ? d.status : undefined,
      };
    }

    // GWP planner output: { event: "gwp_planner_output", data: { markdown, specFiles, plan } }
    if (typeof event.event === 'string' && event.event === 'gwp_planner_output') {
      const d = typeof event.data === 'object' && event.data !== null
        ? (event.data as Record<string, unknown>)
        : {};
      const markdown = typeof d.markdown === 'string' ? d.markdown : '';
      const specFiles = typeof d.specFiles === 'object' && d.specFiles !== null
        ? (d.specFiles as Record<string, string>)
        : {};
      return { kind: 'gwpPlannerOutput', markdown, specFiles, plan: d.plan ?? null };
    }

    // Step completion events from executor: { type: "step-1_completed", output: "...", step_number: 1 }
    // Event type format: <step_id>_completed (e.g., "step-1_completed", "step1_completed")
    const eventType = typeof event.type === 'string' ? event.type : '';

    if (eventType.endsWith('_completed')) {
      const output = typeof event.output === 'string' ? event.output : null;
      // Also check step_output field which may be used by the orchestrator
      const stepOutput =
        output ?? (typeof event.step_output === 'string' ? event.step_output : null);

      // Also check result.output for nested structure from event_formatter
      const resultObj =
        typeof event.result === 'object' && event.result !== null
          ? (event.result as Record<string, unknown>)
          : null;
      const resultOutput =
        resultObj && typeof resultObj.output === 'string' ? resultObj.output : null;
      const finalOutput = stepOutput ?? resultOutput;

      if (finalOutput && finalOutput.length > 0) {
        // Extract step number from various sources
        let stepNum: number | null = null;

        // First try step_number field at top level
        if (typeof event.step_number === 'number') {
          stepNum = event.step_number;
        } else if (typeof event.step_number === 'string') {
          const match = event.step_number.match(/\d+/);
          if (match) {
            stepNum = parseInt(match[0], 10);
          }
        }

        // Try nested step.step_number (backend sends it nested in step object)
        if (stepNum === null && typeof event.step === 'object' && event.step !== null) {
          const stepObj = event.step as Record<string, unknown>;
          if (typeof stepObj.step_number === 'number') {
            stepNum = stepObj.step_number;
          } else if (typeof stepObj.step_number === 'string') {
            const match = String(stepObj.step_number).match(/\d+/);
            if (match) {
              stepNum = parseInt(match[0], 10);
            }
          }
        }

        // Fallback: extract from event type (e.g., "step-1_completed" or "step1_completed")
        if (stepNum === null) {
          const typeMatch = eventType.match(/step[-_]?(\d+)_completed/i);
          if (typeMatch) {
            stepNum = parseInt(typeMatch[1], 10);
          }
        }

        if (stepNum !== null) {
          return { kind: 'stepCompleted', stepNumber: stepNum, output: finalOutput };
        }
      }
    }

    // workspace_action — { type:"workspace_action", action:"clone_repo"|"scan_workspace", workflow_id, url? }
    if (event.type === 'workspace_action') {
      const action =
        event.action === 'clone_repo' || event.action === 'scan_workspace'
          ? (event.action as 'clone_repo' | 'scan_workspace')
          : null;
      const workflowId = typeof event.workflow_id === 'string' ? event.workflow_id : '';
      if (action) {
        return {
          kind: 'workspaceAction',
          action,
          workflowId,
          url: typeof event.url === 'string' ? event.url : undefined,
        };
      }
    }

    // IH context_gathering — { type:"context_gathering", fields:[...] }
    if (event.type === 'context_gathering' && Array.isArray(event.fields)) {
      const fields = (event.fields as Array<Record<string, unknown>>).map((f) => ({
        name: typeof f.name === 'string' ? f.name : '',
        fieldType: typeof f.type === 'string' ? f.type : 'TEXT',
        label: typeof f.label === 'string' ? f.label : '',
        options: Array.isArray(f.options)
          ? (f.options as Array<unknown>).map((o, i) => {
              if (typeof o === 'string') {
                // IH sends options as plain strings — use the string as the label
                return { value: String(i), label: o };
              }
              const obj = o as Record<string, unknown>;
              return {
                value: typeof obj.value === 'string' ? obj.value : String(i),
                label: typeof obj.label === 'string' ? obj.label : String(obj.label ?? o),
              };
            })
          : [],
      }));
      return { kind: 'contextGathering', fields };
    }

    // IH summarized-mode status event — emitted while thinking is being buffered
    if (event.type === 'thinking_status') {
      const statusText = typeof event.content === 'string' ? event.content : 'Thinking…';
      return { kind: 'thinkingStatus', text: statusText };
    }

    // IH v1 content/reasoning_content chunks
    const text = typeof event.content === 'string' ? event.content : null;
    if (!text) {
      return null;
    }
    if (event.type === 'content') {
      return { kind: 'text', text };
    }
    if (event.type === 'reasoning_content') {
      return { kind: 'thinking', text };
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Creates a ModelPort that speaks OpenAI-format streaming chat completions
 * against the v1 Integration Hub (Journey Builder) endpoint.
 *
 * @param backendUrl - Integration Hub base URL (e.g. `http://localhost:8002`)
 * @param getHeaders - Returns auth headers per-request (ensures JWT refresh safety)
 */
export function createOpenAICompatModelPort(
  backendUrl: string,
  getHeaders: () => Promise<Record<string, string>>
): ModelPort {
  return {
    async runTurn(params, emit, signal) {
      const authHeaders = await getHeaders();
      const messages = toOpenAIMessages(params.messages, params.system);

      const resp = await fetch(`${backendUrl}${CHAT_COMPLETIONS_PATH}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...authHeaders,
        },
        body: JSON.stringify({
          model: params.model,
          messages,
          stream: true,
          ...(params.extraBody ?? {}),
        }),
        signal,
      });

      if (!resp.ok) {
        const body = await resp.text().catch(() => '');
        throw new Error(`Integration Hub returned HTTP ${resp.status}: ${body.slice(0, 300)}`);
      }

      if (!resp.body) {
        throw new Error('Integration Hub response body is null');
      }

      const reader = resp.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let rawAccumulated = '';
      let emittedSanitizedText = '';
      let hasExecutionPayloadEvent = false;

      const handleLine = (line: string): void => {
        const trimmed = line.trim();
        if (!trimmed.startsWith('data: ')) {
          return;
        }
        const raw = trimmed.slice(6);
        // IH mid-stream error event — emitted when a capability is matched but the
        // tenant is not entitled to it (not_entitled path). Throw so the error
        // propagates through executeBrainTurn → turn-orchestrator → Canvas error bubble.
        try {
          const maybeError = JSON.parse(raw) as Record<string, unknown>;
          if (maybeError.type === 'error' && typeof maybeError.message === 'string') {
            throw new Error(maybeError.message);
          }
        } catch (e) {
          // Re-throw only real errors, not JSON parse failures
          if (e instanceof SyntaxError) { /* not an error event, continue */ }
          else { throw e; }
        }
        const chunk = parseSSEData(raw);
        if (!chunk) {
          return;
        }
        if (chunk.kind === 'text') {
          rawAccumulated += chunk.text;

          // Emit only sanitized incremental delta so leaked machine payloads
          // never appear in the live chat stream.
          const sanitizedNow = stripPayloadLeaks(rawAccumulated);
          if (sanitizedNow.length > emittedSanitizedText.length) {
            const nextDelta = sanitizedNow.slice(emittedSanitizedText.length);
            emit({ type: 'textDelta', text: nextDelta });
          }
          emittedSanitizedText = sanitizedNow;
        } else if (chunk.kind === 'thinkingStatus') {
          // IH summarized mode: signals that thinking is buffering. Trigger the
          // spinner in the webview while we wait for the reasoning_content summary.
          emit({ type: 'thinking' });
        } else if (chunk.kind === 'thinking') {
          emit({ type: 'thinkingDelta', text: chunk.text });
        } else if (chunk.kind === 'journeyLifecycle') {
          emit({
            type: 'journeyLifecycle',
            eventStatus: chunk.eventStatus,
            eventMessage: chunk.eventMessage,
            data: chunk.data,
          });
        } else if (chunk.kind === 'executionPayloadReady') {
          hasExecutionPayloadEvent = true;
          console.log('[Canvas] SSE execution_payload_ready event received. workflow_id:', chunk.workflowId, 'plan_version:', chunk.planVersion);
          emit({
            type: 'executionPayloadReady',
            workflowId: chunk.workflowId,
            executionPayload: chunk.executionPayload,
            planVersion: chunk.planVersion,
            planVersionCount: chunk.planVersionCount,
          });
        } else if (chunk.kind === 'contextGathering') {
          emit({ type: 'contextGathering', fields: chunk.fields });
        } else if (chunk.kind === 'stepCompleted') {
          emit({
            type: 'stepCompleted',
            stepNumber: chunk.stepNumber,
            output: chunk.output,
          });
        } else if (chunk.kind === 'stepStarted') {
          emit({ type: 'stepStarted', stepNumber: chunk.stepNumber, stepName: chunk.stepName });
        } else if (chunk.kind === 'gwpPlannerOutput') {
          emit({ type: 'gwpPlannerOutput', markdown: chunk.markdown, specFiles: chunk.specFiles, plan: chunk.plan });
        } else if (chunk.kind === 'gwpCodegenOutput') {
          emit({ type: 'gwpCodegenOutput', files: chunk.files });
        } else if (chunk.kind === 'gwpBuilderOutput') {
          emit({ type: 'gwpBuilderOutput', logFile: chunk.logFile, deployedUrl: chunk.deployedUrl, status: chunk.status });
        } else if (chunk.kind === 'gwpTesterOutput') {
          emit({ type: 'gwpTesterOutput', logFile: chunk.logFile, passed: chunk.passed, summary: chunk.summary, status: chunk.status });
        } else if (chunk.kind === 'workspaceAction') {
          console.log('[Canvas] SSE workspace_action received. action:', chunk.action, 'workflow_id:', chunk.workflowId);
          emit({ type: 'workspaceAction', action: chunk.action, workflowId: chunk.workflowId, url: chunk.url });
        }
      };

      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) {
            break;
          }
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split('\n');
          buffer = lines.pop() ?? '';
          for (const line of lines) {
            handleLine(line);
          }
        }
        if (buffer) {
          handleLine(buffer);
        }
      } finally {
        reader.releaseLock();
      }

      // ── Post-stream: extract and strip internal payloads from accumulated text ────
      // The backend may stream internal payloads in multiple ways.
      // Layer 1: Extract context-gathering forms (```json { question, options }```)
      //          as their own SSE event so they render as interactive UI, not raw JSON.
      const formResult = extractEmbeddedForm(rawAccumulated);
      if (formResult) {
        rawAccumulated = formResult.cleaned.trimEnd();
        const c = formResult.chunk;
        if (c.kind === 'contextGathering') {
          emit({ type: 'contextGathering', fields: c.fields });
        }
      }

      // Layer 1.5: Extract execution payload embedded as text/comments and
      // emit structured event for journey/plan file creation.
      if (!hasExecutionPayloadEvent) {
        const payloadResult = extractEmbeddedExecutionPayload(rawAccumulated);
        if (payloadResult) {
          rawAccumulated = payloadResult.cleaned.trimEnd();
          const p = payloadResult.chunk;
          if (p.kind === 'executionPayloadReady') {
            console.log('[Canvas] Embedded execution payload extracted. workflow_id:', p.workflowId);
            emit({
              type: 'executionPayloadReady',
              workflowId: p.workflowId,
              executionPayload: p.executionPayload,
              planVersion: p.planVersion,
              planVersionCount: p.planVersionCount,
            });
            hasExecutionPayloadEvent = true;
          }
        } else {
          console.log('[Canvas] Embedded payload extraction returned null (likely missing workflow_id). hasExecutionPayloadEvent:', hasExecutionPayloadEvent);
        }
      } else {
        console.log('[Canvas] Skipping embedded payload extraction because SSE event already received');
      }

      // Layer 2: Strip remaining execution payload and journey JSON that leaked into text.
      // This handles backend embedding via HTML comments or raw JSON code fences.
      // Machine payload must not appear in chat while structured events remain separate.
      const accumulated = stripPayloadLeaks(rawAccumulated);

      const content: AssistantContent = [{ type: 'text', text: accumulated }];
      return content;
    },
  };
}
