# Changelog

## 0.1.22

### Features

- **Agent management in board/journey configuration**: Added complete agent
  management flow in the Configuration panel, including alternate matched agent
  visibility and in-panel remapping actions.
- **Deterministic control actions for mapping updates**: "Use This Agent",
  "Remove Mapping", and workflow execute actions are now sent as strict control
  payloads through the control-action path (no LLM tool planning payload
  contamination).
- **Execution guardrails for unmapped steps**: Added execution gating on the
  board with an unmapped-steps warning banner and disabled Execute action until
  each step has an agent or tool mapping.
- **Blocked execution event UX**: Added `executionBlocked` event support from
  backend-to-webview with a dismissible blocked-state banner in the board UI.
- **Journey metadata for control actions**: Journey artifacts now persist
  `workflowId` (and schema support) so remove/swap actions from journey context
  can resolve workflow/step identity reliably.
- **Chat action timeline coverage**: Added action cards for new control actions
  (`clearStepAgent`, `executeWorkflow`) to keep chat history aligned with
  configuration operations.

### Fixes

- **Board refresh dedup stability**: Fixed match-hash dedup logic used during
  board refresh after agent swaps.
- **Control payload contamination fix**: Corrected turn orchestration so control
  actions send clean JSON payloads without `thinking`, injected system prompt,
  or tool schemas.
- **Journey remove-mapping fallback gap**: Improved journey action handling to
  resolve workflow/step context from document data when not present in message
  payload.
- **Alternate agent visibility after unmapping**: Fixed Agent tab rendering so
  "Other Matching Agents" remains visible after removing the primary mapping.
- **Scoring clarity update**: Updated alternate-agent score badge labeling to
  show **CI Score** and improved badge readability.

## 0.1.21

### Features

- **Board configuration panel**: Clicking the gear icon on any activity card in
  the `.board` editor now opens a journey-style Configuration panel (Overview,
  Agent, Tools, Users, History tabs) at the bottom of the board, bringing the
  board to full feature-parity with the journey editor for step-level settings.
- **Board delete confirmation modal**: Removed the broken `window.confirm` call
  (which always returned false inside VS Code webviews) and replaced it with a
  styled in-app confirmation modal matching the Add Step dialog, making step
  deletion reliable and visually consistent.
- **Board UI scale (+87.5%)**: Scaled the entire board kanban layout by ×1.875
  for improved readability on high-density displays.

### Fixes

- **`.board` stays in focus during execution**: Step output `.md` files are now
  written silently to disk without auto-opening, so the active `.board` editor
  is never pushed out of view while execution is in progress.
- **`plan.md` opens as rendered markdown preview**: The plan file now opens as a
  rendered preview tab (between `.journey` and `.board`) so all three artifacts
  are accessible, with `.board` always landing as the final active tab.
- **Secondary sidebar no longer auto-opens on startup**: Moved the
  `closeSecondarySideBar` and `closeAuxiliaryBar` calls before the
  `hasOpenEditors()` early-return guard so Copilot/Cursor panels are always
  dismissed on startup, even when previous editors are restored by VS Code.
- **Chat step description alignment**: Fixed continuation lines in multi-line
  step descriptions being rendered as separate misaligned paragraphs in chat
  responses.
- **Removed stale "Set API Key" button**: Removed the `canvas.setApiKey` entry
  from the chat view title bar to reduce visual clutter.

## 0.1.20

### Features

- **Interactive board actions for step maintenance**: Added in-board controls to
  add and remove steps directly from sub-phase lanes.
- **In-board add-step capture flow**: Clicking the add icon now opens a focused
  input flow in the board UI to collect step name and description before
  dispatching the request to chat.
- **Chat-driven regeneration from board actions**: Board add/remove actions now
  route through the chat action pipeline so revised workflow outputs are
  regenerated consistently (.journey, plan markdown, and .board).

### Fixes

- **3-level journey parent mapping correction**: Fixed journey payload mapping
  so step parent linkage resolves against sub-phase identity in 3-level
  workflows, preventing misplaced or orphaned step nodes.
- **Missing-link layout recovery in journey view**: Improved layout behavior to
  recover from incomplete subphase-step edge chains by using data-driven
  fallback placement and synthetic visual linking.
- **Board overflow clipping and accessibility**: Refined board scroll behavior
  so large phase/sub-phase content remains reachable with vertical scrolling at
  the board and phase levels.

### UX Improvements

- **Sub-phase action icon simplification**: Replaced boxed add control with a
  cleaner minimal plus icon treatment for reduced visual noise.
- **Expanded activity readability**: Updated lane/body overflow handling so
  expanded activity cards are less likely to be clipped during review.

## 0.1.19

### Features

- **Fun thinking labels**: The spinner and reasoning block now show a random
  playful label on every new stream (Simmering, Spelunking, RAIing, Beboppin',
  etc.) instead of the static "Thinking", so the two thinking indicators are
  always visually distinct.

Plan versioning : giving user ability to switch between plans and refine and
execute Deterministic agent matching via SHA-256 fingerprinting - targeted
refinement and agents rematching as per conversational flow Method1 look up
table : for query matching, preventing unnecessary hits to Method1 or other
context sources if not relevant

## 0.1.18

### Features

- **Live journey-building state indicators**: The thinking panel now surfaces
  real-time phase labels to guide users through the journey-building flow —
  including Analysing, Fetching from memory, Matching Agents, Agents Matched,
  and per-step Executing labels — so it is always clear what the assistant is
  doing at each stage.
- **Verified latest journey on resumption**: Canvas now correctly loads the most
  recent journey when resuming journey building after signing out, ensuring
  continuity across sessions.

## 0.0.1

- Initial release
