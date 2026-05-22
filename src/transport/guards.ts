/**
 * Runtime guards for brain type contracts.
 *
 * Assertion functions that validate data shapes at transport boundaries.
 * Used by adapters to verify `AssistantContent`, `BrainEvent`, messages,
 * and tool definitions at runtime when crossing the brain ↔ adapter boundary.
 *
 * @module transport/guards
 */

import type { AssistantBlock, AssistantContent, BrainEvent } from '../brain/types';

// ---------------------------------------------------------------------------
// AssistantContent / AssistantBlock
// ---------------------------------------------------------------------------

/**
 * Validates that `value` is a valid `AssistantBlock`.
 * @throws TypeError with descriptive message when invalid
 */
export function assertAssistantBlock(value: unknown): asserts value is AssistantBlock {
  if (typeof value !== 'object' || value === null) {
    throw new TypeError(`AssistantBlock must be an object, got ${typeof value}`);
  }
  const block = value as Record<string, unknown>;

  if (block.type === 'text') {
    if (typeof block.text !== 'string') {
      throw new TypeError(`AssistantBlock[text].text must be a string, got ${typeof block.text}`);
    }
    return;
  }

  if (block.type === 'tool_use') {
    if (typeof block.id !== 'string') {
      throw new TypeError(`AssistantBlock[tool_use].id must be a string, got ${typeof block.id}`);
    }
    if (typeof block.name !== 'string') {
      throw new TypeError(
        `AssistantBlock[tool_use].name must be a string, got ${typeof block.name}`
      );
    }
    // input can be anything (unknown) — no further check required
    return;
  }

  throw new TypeError(
    `AssistantBlock.type must be "text" or "tool_use", got "${String(block.type)}"`
  );
}

/**
 * Validates that `value` is a valid `AssistantContent` (readonly array of AssistantBlocks).
 * @throws TypeError with descriptive message when invalid
 */
export function assertAssistantContent(value: unknown): asserts value is AssistantContent {
  if (!Array.isArray(value)) {
    throw new TypeError(`AssistantContent must be an array, got ${typeof value}`);
  }
  for (let i = 0; i < value.length; i++) {
    try {
      assertAssistantBlock(value[i]);
    } catch (err) {
      throw new TypeError(
        `AssistantContent[${i}]: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  }
}

// ---------------------------------------------------------------------------
// BrainEvent
// ---------------------------------------------------------------------------

/** The set of BrainEvent types that model adapters may emit. */
const ADAPTER_EVENT_TYPES = new Set([
  'thinking',
  'thinkingDelta',
  'textDelta',
  'toolStart',
  'toolUse',
  'toolRunning',
  'toolDone',
]);

/** All BrainEvent types including brain-internal ones. */
const ALL_EVENT_TYPES = new Set([...ADAPTER_EVENT_TYPES, 'toolResult', 'done', 'error']);

/**
 * Validates that `event` conforms to a `BrainEvent` variant.
 *
 * Only checks structural shape — does not validate nested types deeply.
 * @throws TypeError when event shape is invalid
 */
export function assertBrainEvent(event: unknown): asserts event is BrainEvent {
  if (typeof event !== 'object' || event === null) {
    throw new TypeError(`BrainEvent must be an object, got ${typeof event}`);
  }
  const e = event as Record<string, unknown>;
  if (!ALL_EVENT_TYPES.has(e.type as string)) {
    throw new TypeError(
      `BrainEvent.type must be one of [${[...ALL_EVENT_TYPES].join(', ')}], got "${String(e.type)}"`
    );
  }

  switch (e.type) {
    case 'thinkingDelta':
    case 'textDelta':
      if (typeof e.text !== 'string') {
        throw new TypeError(`BrainEvent[${e.type}].text must be a string`);
      }
      break;
    case 'toolStart':
    case 'toolRunning':
    case 'toolDone':
      if (typeof e.name !== 'string') {
        throw new TypeError(`BrainEvent[${e.type}].name must be a string`);
      }
      break;
    case 'toolUse':
      if (typeof e.name !== 'string') {
        throw new TypeError(`BrainEvent[toolUse].name must be a string`);
      }
      if (typeof e.input !== 'object' || e.input === null) {
        throw new TypeError(`BrainEvent[toolUse].input must be an object`);
      }
      break;
    case 'toolResult':
      if (typeof e.name !== 'string') {
        throw new TypeError(`BrainEvent[toolResult].name must be a string`);
      }
      if (typeof e.result !== 'string') {
        throw new TypeError(`BrainEvent[toolResult].result must be a string`);
      }
      break;
    case 'done':
      assertAssistantContent(e.assistantContent);
      break;
    case 'error':
      if (!(e.error instanceof Error)) {
        throw new TypeError(`BrainEvent[error].error must be an Error instance`);
      }
      break;
  }
}

/**
 * Validates that an adapter only emits events it is allowed to
 * (i.e. not `done` or `error`, which are brain-internal).
 *
 * @throws TypeError when the adapter emits a brain-internal event
 */
export function assertAdapterEvent(event: unknown): asserts event is BrainEvent {
  assertBrainEvent(event);
  const e = event as { type: string };
  if (!ADAPTER_EVENT_TYPES.has(e.type)) {
    throw new TypeError(
      `Adapter must not emit "${e.type}" events (brain-internal). Allowed: [${[...ADAPTER_EVENT_TYPES].join(', ')}]`
    );
  }
}
