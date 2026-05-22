/**
 * Parameterized **ModelPort contract tests**.
 *
 * The `describeModelPortContract` helper defines a reusable Mocha suite that
 * every `ModelPort` implementation must pass.  It validates:
 *
 * 1. `runTurn` returns valid `AssistantContent`.
 * 2. Every emitted event passes `assertBrainEvent` / `assertAdapterEvent`.
 * 3. The adapter never emits `done` or `error` (brain-internal events).
 *
 * Individual adapter test files call `describeModelPortContract` with a
 * factory that creates a stubbed or mocked version of their adapter.
 *
 * @module test/model-port-contract.test
 */

import * as assert from 'assert';
import type { ModelPort } from '../brain/ports';
import type { BrainEvent } from '../brain/types';
import { assertAdapterEvent, assertAssistantContent } from '../transport/guards';

// ---------------------------------------------------------------------------
// Reusable contract suite
// ---------------------------------------------------------------------------

/**
 * Registers a Mocha `suite` that exercises the ModelPort contract.
 *
 * @param suiteName - Display name, e.g. `"AnthropicModelPort"`
 * @param factory   - Async factory that returns a fresh `ModelPort` for each test.
 *                    The factory receives no arguments — set up stubs/mocks inside.
 */
export function describeModelPortContract(suiteName: string, factory: () => Promise<ModelPort>) {
  suite(`ModelPort contract: ${suiteName}`, () => {
    let port: ModelPort;
    const minimalParams = {
      messages: [{ role: 'user', content: 'Hello' }] as readonly unknown[],
      tools: [] as readonly unknown[],
      model: 'test-model',
    };

    setup(async () => {
      port = await factory();
    });

    test('runTurn returns valid AssistantContent', async () => {
      const content = await port.runTurn(minimalParams, () => {});
      assertAssistantContent(content);
      assert.ok(content.length > 0, 'AssistantContent should contain at least one block');
    });

    test('every emitted event passes assertAdapterEvent', async () => {
      const events: BrainEvent[] = [];
      await port.runTurn(minimalParams, (ev) => events.push(ev));

      // Must have emitted at least one event (e.g. a textDelta).
      assert.ok(events.length > 0, 'adapter should emit at least one event');

      for (const ev of events) {
        // assertAdapterEvent validates that the event is well-formed AND
        // not a brain-internal event (done / error).
        assertAdapterEvent(ev);
      }
    });

    test('adapter never emits done or error', async () => {
      const forbidden: BrainEvent[] = [];
      await port.runTurn(minimalParams, (ev) => {
        if (ev.type === 'done' || ev.type === 'error') {
          forbidden.push(ev);
        }
      });
      assert.strictEqual(
        forbidden.length,
        0,
        `Adapter must not emit done/error events, got: ${JSON.stringify(forbidden.map((e) => e.type))}`
      );
    });

    test('runTurn content blocks are text or tool_use', async () => {
      const content = await port.runTurn(minimalParams, () => {});
      for (const block of content) {
        assert.ok(
          block.type === 'text' || block.type === 'tool_use',
          `unexpected block type: ${block.type}`
        );
      }
    });
  });
}

// ---------------------------------------------------------------------------
// Stub adapter — validates the contract test itself works
// ---------------------------------------------------------------------------

/**
 * Trivial in-memory ModelPort that returns a single text block and emits one
 * `textDelta` event. Used to verify the contract suite itself passes.
 */
function createStubModelPort(): ModelPort {
  return {
    async runTurn(_params, emit) {
      emit({ type: 'textDelta', text: 'Hello from stub' });
      return [{ type: 'text', text: 'Hello from stub' }];
    },
  };
}

describeModelPortContract('StubModelPort', async () => createStubModelPort());
