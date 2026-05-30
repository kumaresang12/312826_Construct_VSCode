/**
 * Scripted fixture responses for Ask Mode mock development.
 *
 * Each fixture has a pattern to match against the user's question, a short
 * thinking trace (simulates reasoning bullets), and the answer text.
 *
 * These stand in for a real LLM until the Integration Hub Ask Mode endpoint
 * is live. Set `construct.askMode.useMock: false` in VS Code settings to switch
 * to the real backend.
 *
 * @module transport/ask-mode-fixtures
 */

export interface AskModeFixture {
  /** Matched case-insensitively against the user question. */
  pattern: RegExp;
  /** Reasoning bullets streamed before the answer appears. */
  thinking: string[];
  /** Final answer in markdown. */
  answer: string;
  /**
   * Optional artificial delay per word (ms). Defaults to 30.
   * Set higher to simulate a slow/saturated backend.
   */
  wordDelayMs?: number;
  /** When true, the fixture resolves to an error instead of an answer. */
  isError?: boolean;
}

export const ASK_MODE_FIXTURES: AskModeFixture[] = [
  // ── Project summary ───────────────────────────────────────────────────────
  {
    pattern: /what (are we|is this project|is construct)|summarize|overview/i,
    thinking: [
      'Reading project configuration and .construct file…',
      'Identifying core components: construct extension, integration hub, webview…',
      'Summarising architecture layers and boundaries…',
    ],
    answer: `## Project Overview

**Reinvention.AI / Construct** is a VS Code extension that turns the IDE into an AI-powered delivery platform.

### Key components
| Package | Role |
|---|---|
| \`312826_Construct_VSCode\` | VS Code extension — UI, chat, tool loop |
| \`packages/integration-hub\` | Python backend — LLM routing, workflow orchestration |
| \`packages/enterprise-memory\` | Vector store for retrieval-augmented context |
| \`packages/connectors\` | Data connectors (Jira, Confluence, ADO, …) |

### How a turn works
1. User types a prompt in the sidebar chat panel.
2. The extension host streams it to Integration Hub via the Anthropic-compatible API.
3. IH runs the agent loop, emits SSE events, and calls local tools (file ops, journey, plans).
4. The webview receives typed events (\`textDelta\`, \`toolStart\`, \`journeyLifecycle\`, …) and renders them.`,
  },

  // ── Status / progress ─────────────────────────────────────────────────────
  {
    pattern: /status|progress|what.*(done|complete|finished|built)/i,
    thinking: [
      'Checking session context and active workflow state…',
      'Reviewing journey lifecycle events in this conversation…',
      'Summarising completed vs pending steps…',
    ],
    answer: `## Current Status *(mock)*

> **Note:** This is a mock response. In production, Ask Mode will query IH for live workflow state.

### Completed
- ✅ Construct extension core (chat panel, session management, tool loop)
- ✅ Integration Hub v3 (agent_activity events, execution payloads)
- ✅ Ask Mode UI toggle — **you're looking at it now**

### In Progress
- 🔄 Ask Mode backend endpoint (IH side — not yet live)
- 🔄 Enterprise Memory retrieval improvements

### Upcoming
- ⬜ Ask Mode streaming contract finalisation
- ⬜ Contract tests (Pact) for Ask Mode payloads`,
  },

  // ── What should I do next ─────────────────────────────────────────────────
  {
    pattern: /what should i (do|work on|tackle|look at)|next step|where do i start/i,
    thinking: [
      'Analysing conversation context for pending work items…',
      'Cross-referencing journey plan with completed steps…',
      'Selecting highest-priority unblocked task…',
    ],
    answer: `## Suggested Next Steps

1. **Verify the mock toggle works end-to-end** — type a question, confirm you see streaming thinking + answer, no tool cards, no journey lifecycle cards.

2. **Add more fixtures** — open \`src/transport/ask-mode-fixtures.ts\` and add domain-specific Q&A pairs that match your actual feature questions.

3. **Design the Ask Mode answer bubble** — ask yourself: should Ask Mode answers look different from Agent Mode answers? Consider a distinct left-border colour or icon.

4. **Write the contract** — once IH ships Ask Mode, define the exact request/response shape in a shared schema file and replace the mock port with the real adapter.`,
  },

  // ── Code explanation ──────────────────────────────────────────────────────
  {
    pattern: /how does (the )?(model|llm|streaming|turn|brain|tool loop) work/i,
    thinking: [
      'Locating relevant source files: brain/turn.ts, brain/ports.ts, transport/…',
      'Tracing the execution path from webview postMessage to model response…',
      'Checking for abort signal handling and error boundaries…',
    ],
    answer: `## How the Turn Loop Works

\`\`\`
webview                  extension host               IH / LLM
  │                           │                          │
  │── sendPrompt ────────────▶│                          │
  │                    session-coordinator               │
  │                    turn-orchestrator                 │
  │                    executeBrainTurn                  │
  │                           │── messages ─────────────▶│
  │◀── thinking ──────────────│◀── thinkingDelta ────────│
  │◀── textDelta (streamed) ──│◀── textDelta ────────────│
  │◀── toolStart / toolDone ──│   (tool_use block)       │
  │◀── messageDone ───────────│◀── done ─────────────────│
\`\`\`

### Key files
- **\`brain/turn.ts\`** — pure turn loop, no SDK imports, no UI calls
- **\`brain/ports.ts\`** — \`ModelPort\` interface; both Anthropic and mock adapters implement this
- **\`transport/anthropic-model.ts\`** — real Anthropic SDK adapter
- **\`transport/mock-ask-model-port.ts\`** — this mock (streams fixtures instead of calling IH)
- **\`services/chat/webview-sink.ts\`** — translates \`BrainEvent\`s into webview messages`,
  },

  // ── Slow response (latency simulation) ───────────────────────────────────
  {
    pattern: /slow|latency|timeout|loading|spinner/i,
    thinking: [
      'Simulating high-latency backend response…',
      'Waiting for upstream model capacity…',
      'Response received — formatting output…',
    ],
    answer: `This response was intentionally slow to let you test the streaming loading state and the Stop button.

If you clicked **Stop** before this appeared — great, the abort signal works correctly.

If you're reading this, the full slow stream completed. You can now verify:
- The thinking block auto-collapsed when done ✓
- The answer streamed word-by-word ✓
- No zombie spinners remain after completion ✓`,
    wordDelayMs: 120,
  },

  // ── Error simulation ──────────────────────────────────────────────────────
  {
    pattern: /error|fail|crash|500|break/i,
    thinking: ['Routing request to Ask Mode handler…', 'Upstream returned non-2xx status…'],
    answer: 'Simulated Ask Mode error: upstream returned 503 Service Unavailable.',
    isError: true,
  },
];

/** Returns the first fixture whose pattern matches the question, or undefined. */
export function matchFixture(question: string): AskModeFixture | undefined {
  return ASK_MODE_FIXTURES.find((f) => f.pattern.test(question));
}
