/**
 * Mock ModelPort for Ask Mode frontend development.
 *
 * Implements the same ModelPort interface as the real Anthropic adapter so the
 * extension host can swap it in without any webview changes.
 *
 * Two answer strategies (in priority order):
 *
 *  1. RETRIEVAL-BACKED  — when the caller passes `retrievedChunks` (from
 *     MockEnterpriseMemoryPort), the mock synthesises a knowledge answer from
 *     the real Method One content.  Thinking bullets describe what was found in
 *     the enterprise memory search.  This is the primary path for Ask Mode.
 *
 *  2. NAMED FIXTURE FALLBACK — when no chunks are provided (or chunks is
 *     empty), falls back to the hardcoded fixture patterns in
 *     `ask-mode-fixtures.ts`.  Used for generic meta-questions about the
 *     Construct project itself.
 *
 * In both cases the mock strictly emits only:
 *   thinking → thinkingDelta (bullets) → textDelta (answer) → done
 *
 * It NEVER emits tool events, journey lifecycle events, or anything that would
 * trigger the journey/execution flow.  This enforces Ask Mode RULE #0 at the
 * transport layer, mirroring the IH skills-loader constraint.
 *
 * Usage: enabled when `construct.askMode.useMock` is `true` (default).
 *        Flip to `false` once the IH Ask Mode endpoint is live.
 *
 * @module transport/mock-ask-model-port
 */

import type { EMChunk, ModelPort } from '../brain/ports';
import type { AssistantContent, BrainEvent } from '../brain/types';
import { matchFixture } from './ask-mode-fixtures';

// ---------------------------------------------------------------------------
// Delays
// ---------------------------------------------------------------------------

/** Delay between thinking-bullet emissions (ms). */
const THINKING_DELTA_DELAY_MS = 60;

/** Default delay between word emissions (ms). */
const DEFAULT_WORD_DELAY_MS = 30;

// ---------------------------------------------------------------------------
// Fallbacks (used when no chunks AND no named fixture matches)
// ---------------------------------------------------------------------------

const FALLBACK_THINKING = [
  'No enterprise memory results matched this question…',
  'No named fixture matched either — returning generic Ask Mode stub…',
];

const FALLBACK_ANSWER = `I'm running in **Ask Mode (mock)**.

No enterprise knowledge was found for your question. Two ways to get a real answer:

1. **Add a fixture** — open \`src/transport/ask-mode-fixtures.ts\` and add an entry whose \`pattern\` matches your question.
2. **Expand the knowledge base** — the Method One JSON files live in \`data/method_one_plans/\`. Ask about a topic covered there (e.g. *"What are the SAP Core implementation phases?"*).

Set \`construct.askMode.useMock: false\` in VS Code settings to route to the real Integration Hub Ask Mode endpoint.`;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Resolves after `ms` milliseconds, but rejects immediately if the signal fires. */
function delay(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('Aborted', 'AbortError'));
      return;
    }
    const id = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => {
      clearTimeout(id);
      reject(new DOMException('Aborted', 'AbortError'));
    });
  });
}

/** Extracts the user's question text from the last user message in the turn. */
function extractQuestion(messages: readonly unknown[]): string {
  for (let i = messages.length - 1; i >= 0; i--) {
    const msg = messages[i];
    if (
      typeof msg === 'object' &&
      msg !== null &&
      'role' in msg &&
      (msg as { role: unknown }).role === 'user'
    ) {
      const content = (msg as unknown as { content: unknown }).content;
      if (typeof content === 'string') {
        return content;
      }
      if (Array.isArray(content)) {
        for (const block of content) {
          if (
            typeof block === 'object' &&
            block !== null &&
            'type' in block &&
            (block as { type: unknown }).type === 'text' &&
            'text' in block
          ) {
            return String((block as { text: unknown }).text);
          }
        }
      }
    }
  }
  return '';
}

// ---------------------------------------------------------------------------
// Retrieval-backed answer synthesis
// ---------------------------------------------------------------------------

/**
 * Derives source-display names from raw file-slug strings.
 * e.g. "generative-ai-agent-delivery" → "Generative AI Agent Delivery"
 */
function prettifySource(slug: string): string {
  return slug
    .split('-')
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ');
}

/**
 * Builds thinking bullets that describe what the EM search found.
 * Mirrors what a real LLM reasoning trace might say.
 */
function buildThinkingFromChunks(chunks: EMChunk[]): string[] {
  const sources = [...new Set(chunks.map((c) => prettifySource(c.source)))];
  const phases = [...new Set(chunks.map((c) => c.phase))];

  return [
    `Querying enterprise memory for relevant knowledge…`,
    `Retrieved ${chunks.length} result${chunks.length === 1 ? '' : 's'} from ${sources.length} knowledge domain${sources.length === 1 ? '' : 's'}: ${sources.join(', ')}.`,
    `Results span ${phases.length} phase${phases.length === 1 ? '' : 's'}: ${phases.join('; ')}.`,
    `Synthesising a direct answer — no journey plans, no execution payloads.`,
  ];
}

/**
 * Converts retrieved chunks into a structured markdown answer.
 *
 * Groups steps by source + phase so the output reads as a coherent knowledge
 * article rather than a raw dump.  Adheres to Ask Mode RULE #0: no
 * EXECUTION_PAYLOAD, no journey phases, no form questions.
 */
function buildAnswerFromChunks(chunks: EMChunk[], question: string): string {
  // Group: source → phase → steps
  const grouped = new Map<string, Map<string, EMChunk[]>>();
  for (const chunk of chunks) {
    if (!grouped.has(chunk.source)) grouped.set(chunk.source, new Map());
    const byPhase = grouped.get(chunk.source)!;
    if (!byPhase.has(chunk.phase)) byPhase.set(chunk.phase, []);
    byPhase.get(chunk.phase)!.push(chunk);
  }

  const lines: string[] = [];
  lines.push(
    `## Enterprise Knowledge — "${question.slice(0, 80)}${question.length > 80 ? '…' : ''}"\n`
  );
  lines.push(
    `> *Retrieved from enterprise memory (Method One knowledge base). ${chunks.length} relevant result${chunks.length === 1 ? '' : 's'} found.*\n`
  );

  for (const [source, byPhase] of grouped) {
    lines.push(`### ${prettifySource(source)}\n`);
    for (const [phase, steps] of byPhase) {
      lines.push(`**${phase}**\n`);
      for (const step of steps) {
        lines.push(`#### ${step.stepName}`);
        lines.push(`${step.stepDescription}${step.stepDescription.length >= 400 ? '…' : ''}\n`);
      }
    }
  }

  const sourceList = [...new Set(chunks.map((c) => `\`${c.source}\``))].join(', ');
  lines.push(`---\n> **Sources:** ${sourceList}`);

  return lines.join('\n');
}

// ---------------------------------------------------------------------------
// MockAskModelPort
// ---------------------------------------------------------------------------

/**
 * Development mock for Ask Mode that streams knowledge-backed responses.
 *
 * Pass `retrievedChunks` (from {@link MockEnterpriseMemoryPort}) to get an
 * answer synthesised from real Method One content.  Omit or pass an empty
 * array to fall back to named fixture patterns.
 *
 * Drop-in replacement for the Anthropic model port — implements ModelPort so
 * executeBrainTurn drives it identically.
 */
export class MockAskModelPort implements ModelPort {
  constructor(private readonly retrievedChunks: EMChunk[] = []) {}

  async runTurn(
    params: {
      messages: readonly unknown[];
      tools: readonly unknown[];
      system?: string;
      model: string;
      extraBody?: Record<string, unknown>;
    },
    emit: (event: BrainEvent) => void,
    signal?: AbortSignal
  ): Promise<AssistantContent> {
    const question = extractQuestion(params.messages);

    // ── Resolve answer strategy ──────────────────────────────────────────────
    let thinking: string[];
    let answer: string;
    let wordDelayMs = DEFAULT_WORD_DELAY_MS;
    let isError = false;

    if (this.retrievedChunks.length > 0) {
      // Strategy 1: retrieval-backed — synthesise from real Method One chunks
      thinking = buildThinkingFromChunks(this.retrievedChunks);
      answer = buildAnswerFromChunks(this.retrievedChunks, question);
    } else {
      // Strategy 2: named fixture fallback
      const fixture = matchFixture(question);
      thinking = fixture?.thinking ?? FALLBACK_THINKING;
      answer = fixture?.answer ?? FALLBACK_ANSWER;
      wordDelayMs = fixture?.wordDelayMs ?? DEFAULT_WORD_DELAY_MS;
      isError = fixture?.isError ?? false;
    }

    try {
      // ── 1. Thinking phase ────────────────────────────────────────────────
      emit({ type: 'thinking' });
      await delay(THINKING_DELTA_DELAY_MS, signal);

      for (const bullet of thinking) {
        emit({ type: 'thinkingDelta', text: `${bullet}\n` });
        await delay(THINKING_DELTA_DELAY_MS * 3, signal);
      }

      // ── 2. Error simulation ──────────────────────────────────────────────
      if (isError) {
        emit({ type: 'error', error: new Error(answer) });
        return [];
      }

      // ── 3. Answer streaming — word by word ───────────────────────────────
      const words = answer.split(' ');
      let accumulated = '';

      for (let i = 0; i < words.length; i++) {
        const chunk = i === 0 ? words[i] : ` ${words[i]}`;
        emit({ type: 'textDelta', text: chunk });
        accumulated += chunk;
        await delay(wordDelayMs, signal);
      }

      // ── 4. Done ──────────────────────────────────────────────────────────
      emit({ type: 'done', assistantContent: [{ type: 'text', text: accumulated }] });

      return [{ type: 'text', text: accumulated }];
    } catch (err) {
      // Abort is normal (user hit Stop) — re-throw so executeBrainTurn handles it.
      throw err;
    }
  }
}
