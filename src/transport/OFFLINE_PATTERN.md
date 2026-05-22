# Offline / Mock Pattern — Feature Toggle Architecture

This directory contains the **offline mock infrastructure** for Canvas features,
allowing them to work independently of the Integration Hub backend via feature
toggles.

## Pattern Overview

Each feature that requires backend integration gets three layers:

```
Real Backend Path (default)
├── Calls IH via HTTP (OpenAI-compatible or custom endpoint)
└── Feature flag (e.g., `canvas.askMode.useMock`) defaults to OFF

Mock/Offline Path (fallback)
├── Implements the same port interface as the real adapter
├── Uses local data files (JSON, fixtures) instead of HTTP
└── Feature flag set to ON to activate
```

This allows frontend development to proceed independently and provides graceful
degradation.

## Current Offline Features

### 1. Ask Mode (Production-Ready)

**Files:**

- `ask-mode-system-prompt.ts` — RULE #0 system prompt (no journey/execution)
- `mock-ask-model-port.ts` — Streams responses from retrieved chunks or fixtures
- `mock-em-port.ts` — Keyword-searches local Method One knowledge base
- `ask-mode-fixtures.ts` — Hardcoded Q&A patterns for common questions

**Data:**

- `../data/method_one_plans/` — 27 JSON files with structured knowledge (phases,
  steps, descriptions)
- `../data/method_one_summaries/` — 27 text summaries (optional supporting
  material)

**Configuration:**

- `canvas.askMode.useMock` (default: `false`) — Toggle to activate offline path
- When `true` and mode is `ask`, uses mock EM port + mock model port instead of
  IH

**Port Contracts:**

- `EnterpriseMemoryPort.search(query, topK)` — Retrieve knowledge chunks
- `ModelPort.runTurn(params, emit, signal)` — Stream Q&A response

**Lifecycle:**

1. User signs in (Keycloak auth required)
2. User sends message in Ask Mode
3. If `askMode.useMock` is true: keyword-search local knowledge, synthesize
   answer
4. If false: send `ask_mode: true` to IH, use real backend response
5. Both paths emit identical events (thinking, textDelta, done)

**Future Expansion:**

- Add more JSON knowledge domains alongside `method_one_plans/`
- Swap keyword scoring for semantic search (with local embeddings)
- Add multi-turn context persistence across mock sessions

---

## Architecture for Adding New Offline Features

When adding a new feature with offline support, follow this pattern:

### Step 1: Define the Port Interface

In `../brain/ports.ts`, add a new port interface:

```typescript
export interface FeatureXPort {
  execute(input: InputType): Promise<OutputType>;
}
```

### Step 2: Create Mock Implementation

In `src/transport/mock-feature-x-port.ts`:

```typescript
import type { FeatureXPort } from '../brain/ports';

export class MockFeatureXPort implements FeatureXPort {
  constructor(private readonly dataDir: string) {}

  async execute(input: InputType): Promise<OutputType> {
    // Load local data, apply mock logic, return output
  }
}
```

### Step 3: Add Configuration

In `package.json`, add feature flag:

```json
"canvas.featureX.useMock": {
  "type": "boolean",
  "default": false,
  "description": "Use mock/offline mode for Feature X"
}
```

### Step 4: Wire in Orchestrator

In turn-orchestrator or relevant service:

```typescript
const useMock = vscode.workspace
  .getConfiguration('canvas')
  .get<boolean>('canvas.featureX.useMock', false);

if (useMock) {
  port = new MockFeatureXPort(dataDir);
} else {
  port = await createRealAdapter();
}
```

### Step 5: Add Tests

Create `src/transport/mock-feature-x-port.test.ts` with:

- Fixture/data validation tests
- Contract compliance tests
- Event emission tests

---

## Design Principles

1. **Same Contract** — Mock and real adapters implement identical interfaces;
   clients don't care which is active.
2. **Feature Flags** — Configuration key should follow
   `canvas.<feature>.useMock` pattern; always default OFF (prefer real backend).
3. **Local Data** — All offline data lives in `data/` and is bundled with the
   extension.
4. **Event Parity** — Mock ports emit the exact same BrainEvent shapes as real
   adapters.
5. **Graceful Fallback** — If offline data is missing or incomplete, mock should
   degrade gracefully (empty results, generic fallback message) rather than
   crash.

---

## File Organization

```
src/transport/
├── OFFLINE_PATTERN.md (this file)
├── ask-mode-fixtures.ts
├── ask-mode-system-prompt.ts
├── mock-ask-model-port.ts
├── mock-em-port.ts
└── [future offline features]

data/
├── method_one_plans/         # Ask Mode knowledge base (27 JSON files)
├── method_one_summaries/     # Supporting text (optional)
└── [future data sources]
```

---

## Testing Offline Features

1. **Enable mock mode:**

   ```json
   "canvas.askMode.useMock": true
   ```

2. **Run in Extension Development Host without IH running:**
   - Sign in (auth still required)
   - Send a prompt
   - Verify streaming response from local data

3. **Verify event shape parity:**
   - Compare mock events with real IH events using dev console
   - Confirm thinking/textDelta/done sequence is identical

---

## Migration to Production

When a real backend is ready:

1. Implement the real adapter (e.g., `CreateIntegrationHubAskModelPort`)
2. Set feature flag default to `false`
3. Keep mock code in place (locked behind feature flag)
4. Optionally document switch-back procedure for local development

---

## Common Questions

**Q: Why not use MSW (Mock Service Worker)?**

- Offline mode isn't just for testing; it's for production graceful degradation
  and independent frontend dev.
- Local data (JSON) is bundled with the extension and doesn't require network
  interception.

**Q: Why keep this code if the backend is live?**

- Feature flags allow fast local iteration without IH latency.
- Enables demonstrations/POCs in disconnected environments.
- Provides fallback if IH becomes temporarily unavailable.

**Q: How do I add new knowledge to Ask Mode?**

- Add a new JSON file to `data/method_one_plans/` with the same structure as
  existing files (phase, stepNumber, stepName, stepDescription).
- Keyword score will automatically pick it up.

**Q: Can I customize the keyword scoring?**

- Yes — edit `packages/canvas/src/transport/mock-em-port.ts`, `scoreStep()`
  function. Current implementation is BM25-like; could be swapped for TF-IDF or
  semantic search.
