# Canvas

AI orchestration frontend for VS Code. Canvas provides a chat interface, project management, and journey visualization — communicating with an Anthropic-compatible backend via the Anthropic TypeScript SDK.
Canvas owns UI/session/tool execution while Integration Hub owns workflow reasoning policy.

Each project is a folder with a `.canvas` metadata file. The chat panel streams LLM responses, executes local and MCP tools, and renders markdown. The Journey editor visualizes `.journey` workflow files as interactive directed graphs.

## Features

- **Chat** — Sidebar view (one per session) with streaming responses, real-time tool execution feedback, and markdown rendering
- **Projects** — Create and open projects with `.canvas` metadata (backend URL, MCP server configs)
- **Journey Editor** — Custom editor for `.journey` workflow files rendered as interactive directed graphs via React Flow. Hierarchical phase/step/agent view.
- **Local Tools** — Built-in tools for file operations (`read_file`, `save_file`, `open_file`, `delete_file`, `rename_file`, `create_directory`, `search_files`, `search_content`, `list_files`), plan/source artifact CRUD (`create/update/delete/list` descriptive plans and `create/edit/delete` source files), media artifacts (`save_image`, `save_video`), journey CRUD operations, workflow stage transitions (`advance_workflow`, `return_workflow` — require user approval), and interaction tools (`clarify` for disambiguation, `select_tool` for tool choice, `open_extension_marketplace` for extension discovery). When the Hub emits the `notifications/project_saved` MCP notification after a proxied save, Canvas runs git init on the workspace (see `host/mcp-callbacks.ts`)
- **MCP Integration** — Connect external tool servers via [Model Context Protocol](https://modelcontextprotocol.io) with stdio and HTTP transports
- **Secure API Key** — Stored in VS Code Secret Storage with automatic migration from deprecated settings

## Requirements

- VS Code **1.101+**
- Node.js **20+**
- An Anthropic-compatible backend (or `https://api.anthropic.com`)

## Getting Started

```bash
git clone <repo-url>
cd <repo-root>
pnpm install
uv sync
```

Press **F5** in VS Code to launch the Extension Development Host.

### Quick Start

1. **Create a project** — Command Palette → `Canvas: Create Project` → pick a folder, name, and backend URL
2. **Set your API key** — Command Palette → `Canvas: Set API Key`
3. **Chat** — Command Palette → `Canvas: Open Chat` (or Canvas sidebar → Chat) → type a prompt
4. **Journey** — Create a `.journey` file (or let the LLM create one via tools) → opens automatically in the Journey editor

### Adaptive Agent Local Testing (ASL)

For local Minikube deployment, ADK agent health checks, and one-command A2A test script usage, see:

- `auxiliary-services-layer/LOCAL_MINIKUBE_SETUP.md` (section: `5a. Test a deployed agent with the helper script`)

Quick command (from repo root):

```bash
./auxiliary-services-layer/scripts/test_agent_run.sh
```

### Project Structure

Each Canvas project is a folder containing a `.canvas` JSON file with project metadata. The workspace root is the project folder.

## Architecture

```
src/
  extension.ts        Entry point — wires domains, registers providers & commands
  project/            Create/open projects, .canvas schema (zod validation)
  chat/               Session lifecycle, message types (pure domain)
  services/chat/      Turn orchestration, session coordination, tool resolution, elicitation
  brain/              Core turn loop + shared types/ports for model/tool execution
  journey/            Journey domain (schema, service, tools, phase/step/agent hierarchy)
  transport/          Anthropic SDK client factory
  tools/              Local betaZodTool definitions (catalog, filesystem/, plans, source code, media)
  util/               Shared utilities (errors, path-utils, secrets)
  mcp/                MCP client manager, tool bridge, tool-action registry (pure domain, no VSCode deps)
  host/               Extension host layer — runtime, MCP callbacks, chat-composition, startup behavior
  views/
    home/             Home panel (WebviewPanel) — project creation & recent projects
    extensions/       Extensions sidebar (WebviewViewProvider) — agents and tools catalog
    chat/             Chat view (WebviewViewProvider, sidebar) — prompt & response stream
    journey/          Journey editor — React Flow graph with hierarchical layout
    tree/             File tree (TreeDataProvider) — workspace file listing

webview/              React source for webview UIs
  home/               New project form & recent projects list
  chat/               Chat messages, tool blocks, elicitation forms, markdown rendering
  journey/            React Flow graph with hierarchical layout
  shared/             acquireVsCodeApi wrapper
```

### Data Flow

1. User types a prompt in the **Chat webview** (React)
2. The webview posts the message to the extension host via `postMessage`
3. The **services/chat** module (session-coordinator, turn-orchestrator) creates/resumes a session and builds the messages array
4. **services/chat** prepares local + MCP tools and calls `executeBrainTurn`
5. `executeBrainTurn` uses `client.messages.stream` per turn and emits text/tool events to the webview
6. When the model emits `tool_use`, Canvas executes the corresponding local/MCP tool and appends `tool_result` blocks
7. Integration Hub applies workflow/stage policy server-side (system framing + tool filtering) using the Anthropic-compatible payload
8. The loop continues until no `tool_use` blocks remain, then the final assistant message is appended to session history

### Domain Boundaries

| Module | Responsibility | VSCode API? |
|--------|---------------|-------------|
| `project/` | `.canvas` file CRUD, zod schema | Yes |
| `chat/` | Session state, message model (pure domain) | No |
| `services/chat/` | Turn orchestration, session coordination, tool resolution, elicitation | No |
| `brain/` | Tool loop orchestration (`executeBrainTurn`), event/types/ports | No |
| `journey/` | Journey domain (schema, service, repository, I/O, tools) | Mixed |
| `transport/` | Anthropic client factory | No |
| `tools/` | Local tool definitions & handlers | Yes |
| `mcp/` | MCP client lifecycle, tool bridge | No |
| `host/` | Client/model resolution, MCP callbacks, chat composition, startup | Yes |
| `views/` | Webview providers, tree provider | Yes |

### Journey Node Types

The journey editor supports two node types in a hierarchical phase/step/agent layout:

| Node Type | Purpose | Visual |
|-----------|---------|--------|
| `journeyStep` | Phase or step — top-level stages (phases) or activities within a phase (steps) | Card with phase/step metadata |
| `agent` | AI agent assigned to a step | Circular node with icon and label |

Flow edges connect phases, steps, and agents.

## MCP Server Configuration

Add MCP servers to your `.canvas` project file:

```json
{
  "name": "My Project",
  "createdAt": "2025-01-01T00:00:00.000Z",
  "backendUrl": "https://api.anthropic.com",
  "mcpServers": [
    {
      "name": "local-tools",
      "transport": "stdio",
      "command": "npx",
      "args": ["-y", "my-mcp-server"],
      "env": { "API_KEY": "..." }
    },
    {
      "name": "remote-api",
      "transport": "http",
      "url": "https://example.com/mcp"
    }
  ]
}
```

MCP tools are automatically discovered and namespaced as `mcp__<serverName>__<toolName>` to avoid collisions with local tools. Tool list changes are picked up automatically on the next prompt.

## Development

```bash
cd packages/canvas
pnpm run compile      # Type-check + esbuild bundle
pnpm run watch        # Watch mode (parallel tsc + esbuild)
pnpm run lint         # ESLint with @typescript-eslint
pnpm run test         # Extension integration tests
```

### Build Output

| Output | Source | Format |
|--------|--------|--------|
| `dist/extension.js` | `src/extension.ts` | CJS (Node) |
| `dist/webview/<name>/index.js` | `webview/<name>/index.tsx` | IIFE (Browser) |

### Quality Workflow

Use this sequence before opening a PR:

1. **Pass 1 — correctness**: implement behavior changes in small, focused commits (one concern per change)
2. **Pass 2 — maintainability**: remove duplication, clarify naming, and simplify control flow in edited files
3. **Pass 3 — documentation**: update JSDoc and README notes for any changed public behavior or contracts
4. Run `pnpm run compile` to catch type and build regressions
5. Run `pnpm run lint` and resolve warnings/errors in changed files
6. Run `pnpm run test` for behavior-level validation in Extension Host
7. Manually verify key UX paths in the Extension Development Host:
   - project creation/opening
   - chat streaming and tool execution
   - journey file open/render/edit flow

### JSDoc Conventions

- Use `@module` tags that mirror the path under `src/` (for example `tools/filesystem/read-file` for `src/tools/filesystem/read-file.ts`)
- Add JSDoc to all exported functions, classes, interfaces, and non-trivial helpers
- Start with intent and behavior, then include details (side effects, assumptions, invariants)
- Describe side effects (filesystem, VSCode APIs, network calls) and mutation behavior
- Keep comments implementation-adjacent and concise; explain intent, not syntax
- Use `@param`, `@returns`, `@throws` tags for function signatures
- Prefer concrete wording over generic comments (e.g. "uses WorkspaceEdit so custom editor receives change events")
- Use `@internal` for non-exported helpers that are documented for maintainers
- Update docs in the same PR when behavior or contracts change

### Adding a New Local Tool

1. Create a `betaZodTool` definition in `src/tools/`
2. Export the factory and add it to `createToolCatalog()` in `src/tools/catalog.ts`
3. Ensure tool input/output strings are machine-parseable so Integration Hub policy can reason from tool transcripts
4. The turn orchestrator picks it up automatically — no other wiring needed

### Adding a New Journey Node Type

1. Create a React component in `webview/journey/nodes/`
2. Use the `useNodeAction` hook from `webview/journey/hooks.ts` for the add-node button
3. Export it from `webview/journey/nodes/index.ts`
4. Register it in the `nodeTypes` map in `webview/journey/App.tsx`
5. Add the type variant to `journeyNodeSchema` in `src/journey/schema.ts`
6. Add CSS styles in `webview/journey/styles.css`
7. Add the node type to `NODE_BUCKETS` and handle its positioning in `webview/journey/layout.ts`

## Configuration

| Setting | Description | Default |
|---------|-------------|---------|
| `canvas.model` | Model identifier for chat | `claude-sonnet-4-20250514` |
| `canvas.apiKey` | *Deprecated* — use `Canvas: Set API Key` command | — |

## Commands

| Command | Description |
|---------|-------------|
| `Canvas: Create Project` | Opens the Home panel to create a new project |
| `Canvas: Open Home` | Opens the Home panel |
| `Canvas: Open Chat` | Opens the chat view in the sidebar (or focuses it if already open) |
| `Canvas: Open Extensions` | Opens the Extensions panel (MCP extensions browser) |
| `Canvas: Set API Key` | Prompts for and securely stores the API key |
| `Canvas: Set Feature Flags` | Placeholder for future feature toggles |

## Troubleshooting

| Issue | Solution |
|------|----------|
| Chat shows "No workspace folder" | Open a folder (File → Open Folder) that contains a `.canvas` file |
| API key not working | Run `Canvas: Set API Key` from the Command Palette; ensure the key is valid for your backend |
| MCP server fails to connect | Check the Canvas MCP output channel for connection errors; verify `command`/`args` or `url` in `.canvas` |
| Journey editor blank | Ensure the `.journey` file contains valid JSON matching the journey schema |

## License

Proprietary — Accenture
