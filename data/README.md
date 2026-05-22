# Method One Knowledge Base

Local copy of the Method One transformation framework knowledge base, used by
Ask Mode when running offline or in mock mode.

## Structure

### `method_one_plans/` (27 JSON files)

Each file represents a transformation journey type. JSON format:

```json
[
  {
    "phase": "Phase 1: Discover & Envision",
    "stepNumber": 1,
    "stepName": "Step name here",
    "stepDescription": "Detailed step description..."
  },
  ...
]
```

**Used by:**

- `mock-em-port.ts` — Keyword-scores step names and descriptions to answer user
  questions in Ask Mode
- Frontend can construct knowledge answers without calling Enterprise Memory
  (Milvus)

**Files included:**

- `application-managed-services.json`
- `application-migration-modernization-rehosting.json`
- `application-migration-modernization-replatforming.json`
- `art-reinvention.json`
- `continuous-threat-exposure-management-ctem.json`
- `cost-productivity-reinvention.json`
- `custom-software-development-agile.json`
- `custom-software-development.json`
- `data-platform-migration-rehosting.json`
- `data-platform-migration-replatforming.json`
- `data-platform-modernization.json`
- `dynamics-365-erp-implementation.json`
- `ecommerce-implementation.json`
- `generative-ai-agent-delivery.json`
- `identity-security.json`
- `infrastructure-managed-services.json`
- `infrastructure-vulnerability-management.json`
- `journey-reinvented-operations.json`
- `manufacturing-execution-systems.json`
- `operations-managed-services.json`
- `oracle-fusion-transformation.json`
- `product-lifecycle-management-transformation.json`
- `responsible-ai.json`
- `salesforce-value-transformation-delivery.json`
- `sap-core.json`
- `transformation-strategy-integrated-roadmap.json`
- `unified-approach-managed-services.json`

### `method_one_summaries/` (27 text files)

High-level summaries of each transformation journey (optional reference
material). Not currently used by Ask Mode but available for future features
(e.g., journey selector UI).

## How Ask Mode Uses This

1. User asks a question in Ask Mode (with `canvas.askMode.useMock: true`)
2. `mock-em-port.ts` tokenizes the question and scores all 27 JSON files
3. Top 5 most-relevant steps are returned as `EMChunk[]`
4. `mock-ask-model-port.ts` receives chunks and synthesizes a markdown answer
5. Webview renders thinking trace + answer (no tools, no journey lifecycle
   events)

## Example Questions & Answers

**Q: "What are the phases of SAP Core implementation?"**

- Scores: `sap-core.json` returns phases + steps
- Answer: Structured list of phases, key methods

**Q: "How do we approach Responsible AI?"**

- Scores: `responsible-ai.json` returns relevant controls + assessment methods
- Answer: Framework overview, key methods

**Q: "What's in the Generative AI Agent Delivery journey?"**

- Scores: `generative-ai-agent-delivery.json`
- Answer: Discovery, design, implementation phases + key methods

## Adding New Knowledge

1. Create a new JSON file with the same structure as existing files
2. Place in `method_one_plans/`
3. Keyword scoring will automatically pick it up
4. To force refresh, clear `canvas.askMode.useMock` cache or restart IDE

## Improving Retrieval

Current implementation uses **keyword scoring** (BM25-like):

- +3 points: keyword in step name (word boundary match)
- +2 points: keyword in step name (substring)
- +1 point: keyword in step description

Future improvements:

- Semantic search with local embeddings (e.g., TensorFlow.js)
- Hybrid scoring (keyword + semantic)
- Query expansion (synonym detection)
- Custom weights per knowledge domain

## License & Attribution

Method One is proprietary Accenture content. This copy is for
development/testing purposes only.
