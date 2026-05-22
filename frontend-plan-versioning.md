# Frontend Integration: Plan Version History

> **Scope:** Targeted changes only — no UI redesign required.  
> **Backend PR:** Plan versioning (PlanSnapshot, `plan_versions`, `target_plan_version`)  
> **Goal:** Let a user scroll up in a chat, pick an earlier plan version, and execute it instead of the latest one.

---

## 1. What changed on the backend (read-only for FE)

| Area | What changed |
|---|---|
| `execution_payload_ready` SSE event | Now includes `plan_version` (int, 1-based) and `plan_version_count` (int, total versions so far) in `data` |
| `ChatCompletionRequest` body | Accepts a new optional field `target_plan_version` (int, 1-based) |
| Backend payload resolution | When `target_plan_version` is present, backend fetches that exact historical snapshot — ignores conversation history entirely |

---

## 2. New SSE event shape — `execution_payload_ready`

The event is emitted every time the user approves a plan (including after refinements). **The shape is backward-compatible** — only two fields were added.

```jsonc
{
  "type": "event",
  "eventName": "execution_payload_ready",
  "eventStatus": "ready",
  "eventMessage": "Execution payload ready",
  "data": {
    "workflow_id": "wf-abc123def456",
    "plan_version": 2,            // ← NEW: which version this payload is (1-based)
    "plan_version_count": 2,      // ← NEW: total versions saved for this workflow so far
    "execution_payload": { ... }  // unchanged — same structure as before
  }
}
```

### Version lifecycle example

| User action | `plan_version` emitted |
|---|---|
| User approves the initial plan | `1` |
| User requests changes → refines → approves again | `2` |
| Another refinement cycle → approves | `3` |

---

## 3. What the frontend must save

On every `execution_payload_ready` event, persist a snapshot entry **keyed by `workflow_id + plan_version`**.  
Suggested local structure (filesystem / localStorage / Redux slice — up to FE):

```jsonc
// key: "wf-abc123def456_v2"
{
  "workflow_id": "wf-abc123def456",
  "plan_version": 2,
  "plan_version_count": 2,
  "saved_at": "2026-04-20T10:32:00Z",   // timestamp the FE adds
  "label": "v2",                          // display label, can be enriched
  "execution_payload": { ... }            // full payload blob from the event
}
```

> **Important:** do not discard the previous snapshot when a newer one arrives — append to the list. This is what enables the "go back to v1" flow.

---

## 4. New request field — `target_plan_version`

Add this optional integer field to the chat completion request body when the user wants to execute a specific historical version.

```jsonc
// POST /chat/completions  (or equivalent endpoint)
{
  "model": "...",
  "messages": [ ... ],
  "conversation_id": "conv-xyz",
  "workflow_id": "wf-abc123def456",   // existing field — must be present
  "target_plan_version": 1            // ← NEW: send the version number to execute
}
```

When `target_plan_version` is **absent or null**, the backend behaves exactly as before (picks the latest payload). No behaviour change for the default flow.

---

## 5. Trigger points — when to send `target_plan_version`

### 5a. Explicit UI action (recommended first pass)

Render a **version history panel** or **dropdown** next to each plan card in the chat. When the user clicks "Execute v1":

1. Construct a chat message: `"Please execute plan version 1."`  
2. Add `target_plan_version: 1` to the request body.  
3. Send. Backend resolves and runs that snapshot.

```typescript
// Pseudocode
function executeVersion(workflowId: string, version: number) {
  sendChatRequest({
    messages: [...conversationHistory, {
      role: "user",
      content: `Please execute plan version ${version}.`
    }],
    workflow_id: workflowId,
    target_plan_version: version,   // ← the key addition
  });
}
```

### 5b. Conversational (natural language — no extra FE work needed)

If the user types _"execute the first one"_ or _"run the original plan"_ without any UI click, the backend LLM classification will detect execute intent but `target_plan_version` will be `null`. In that case the backend falls back to the conversation-history extraction and the workflow-stored latest payload.  
> **This path does not need any FE change** — the user will get the latest version. A future NLP-to-version-number mapping on the backend can improve this without any further FE work.

---

## 6. Displaying version history in the chat (suggested UX)

This is optional for the first pass but recommended for discoverability:

- After receiving `execution_payload_ready` with `plan_version > 1`, render a collapsed **"Version history"** chip/button above the plan card.
- Expanding it shows a list: `v1 — original plan`, `v2 — added compliance step`, etc.  
  - The label can be the saved timestamp initially; later the backend or FE can derive a diff summary.
- Each entry has an **"Execute this version"** button that calls `executeVersion(workflowId, version)` above.

---

## 7. Edge cases to handle

| Scenario | FE handling |
|---|---|
| `target_plan_version` requested but version doesn't exist (backend returns warning) | Backend falls through to latest — no error. FE can optionally show a toast: _"Version not found, running latest instead."_ |
| Server restart — in-memory snapshots lost | `plan_version` will reset to `1` on the next approval. FE-persisted snapshots are still valid as locally-owned blobs; FE can re-execute using the locally saved `execution_payload` passed directly (see §8). |
| User approves the same plan twice without any changes | `plan_version` increments. Both snapshots are identical in content. This is harmless. |

---

## 8. Optional enhancement — send the full payload blob instead of version number

If the FE has the payload saved locally (§3) and wants zero dependency on backend snapshot storage, it can send the blob directly in the request body. The backend already supports this via `target_plan_version` but an alternative future field `target_execution_payload` can be added if needed.  
**This is not needed for the initial implementation** — `target_plan_version` is sufficient.

---

## 9. Summary of FE changes (minimal list)

1. **SSE handler** — on `execution_payload_ready`, read `data.plan_version` and `data.plan_version_count`; save snapshot locally tagged with `workflow_id + plan_version`. *(~1 hour)*  
2. **Request serialiser** — add `target_plan_version?: number` to the chat request model/type. *(~15 min)*  
3. **Version history UI** — render a version list when `plan_version_count > 1`; each entry has an "Execute" button that sends `target_plan_version`. *(~4–6 hours)*  

Total estimated FE effort: **~1 day**.
