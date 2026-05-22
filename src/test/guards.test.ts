/**
 * Unit tests for the runtime guards module.
 *
 * @module test/guards.test
 */

import * as assert from 'assert';
import {
  assertAdapterEvent,
  assertAssistantBlock,
  assertAssistantContent,
  assertBrainEvent,
} from '../transport/guards';

suite('Guards: assertAssistantBlock', () => {
  test('accepts valid text block', () => {
    assert.doesNotThrow(() => assertAssistantBlock({ type: 'text', text: 'hello' }));
  });

  test('accepts valid tool_use block', () => {
    assert.doesNotThrow(() =>
      assertAssistantBlock({
        type: 'tool_use',
        id: 'tu_1',
        name: 'read_file',
        input: { path: 'foo' },
      })
    );
  });

  test('rejects non-object', () => {
    assert.throws(() => assertAssistantBlock('string'), /must be an object/);
    assert.throws(() => assertAssistantBlock(null), /must be an object/);
    assert.throws(() => assertAssistantBlock(42), /must be an object/);
  });

  test('rejects unknown type', () => {
    assert.throws(
      () => assertAssistantBlock({ type: 'image', url: 'x' }),
      /must be "text" or "tool_use"/
    );
  });

  test('rejects text block with missing text', () => {
    assert.throws(() => assertAssistantBlock({ type: 'text' }), /text must be a string/);
  });

  test('rejects tool_use block with missing id', () => {
    assert.throws(
      () => assertAssistantBlock({ type: 'tool_use', name: 'x', input: {} }),
      /id must be a string/
    );
  });
});

suite('Guards: assertAssistantContent', () => {
  test('accepts empty array', () => {
    assert.doesNotThrow(() => assertAssistantContent([]));
  });

  test('accepts array of valid blocks', () => {
    assert.doesNotThrow(() =>
      assertAssistantContent([
        { type: 'text', text: 'hello' },
        { type: 'tool_use', id: '1', name: 't', input: {} },
      ])
    );
  });

  test('rejects non-array', () => {
    assert.throws(() => assertAssistantContent('not array'), /must be an array/);
  });

  test('rejects array with invalid element', () => {
    assert.throws(
      () => assertAssistantContent([{ type: 'text', text: 'ok' }, { type: 'bad' }]),
      /AssistantContent\[1\]/
    );
  });
});

suite('Guards: assertBrainEvent', () => {
  test('accepts all valid event types', () => {
    assert.doesNotThrow(() => assertBrainEvent({ type: 'thinking' }));
    assert.doesNotThrow(() => assertBrainEvent({ type: 'textDelta', text: 'hi' }));
    assert.doesNotThrow(() => assertBrainEvent({ type: 'toolStart', name: 'read_file' }));
    assert.doesNotThrow(() => assertBrainEvent({ type: 'toolUse', name: 'x', input: {} }));
    assert.doesNotThrow(() => assertBrainEvent({ type: 'toolRunning', name: 'x' }));
    assert.doesNotThrow(() => assertBrainEvent({ type: 'toolDone', name: 'x' }));
    assert.doesNotThrow(() =>
      assertBrainEvent({
        type: 'done',
        assistantContent: [{ type: 'text', text: 'done' }],
      })
    );
    assert.doesNotThrow(() => assertBrainEvent({ type: 'error', error: new Error('fail') }));
  });

  test('rejects unknown event type', () => {
    assert.throws(() => assertBrainEvent({ type: 'unknown' }), /must be one of/);
  });

  test('rejects textDelta without text', () => {
    assert.throws(() => assertBrainEvent({ type: 'textDelta' }), /text must be a string/);
  });
});

suite('Guards: assertAdapterEvent', () => {
  test('rejects done event from adapter', () => {
    assert.throws(
      () =>
        assertAdapterEvent({
          type: 'done',
          assistantContent: [],
        }),
      /must not emit "done"/
    );
  });

  test('rejects error event from adapter', () => {
    assert.throws(
      () => assertAdapterEvent({ type: 'error', error: new Error('x') }),
      /must not emit "error"/
    );
  });

  test('accepts valid adapter events', () => {
    assert.doesNotThrow(() => assertAdapterEvent({ type: 'textDelta', text: 'hi' }));
    assert.doesNotThrow(() => assertAdapterEvent({ type: 'toolStart', name: 'x' }));
  });
});
