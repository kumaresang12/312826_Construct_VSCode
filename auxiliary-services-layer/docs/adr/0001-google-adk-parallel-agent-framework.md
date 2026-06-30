# ADR-0001: Google ADK as a Parallel Agent Framework for Adaptive Agents

**Status:** Accepted  
**Date:** 2026-06-30  
**Branch:** `feat/RIAI-7706-target-env-abstraction`  
**Authors:** Raksha Ramkumar

---

## Context

The adaptive agents service in ASL generates self-contained agent microservices from a configuration object. Until this change, all generated agents used a single execution stack:

- **LangGraph** (`langgraph.prebuilt.create_react_agent`) for the ReAct agent loop
- **LangChain-LiteLLM** (`langchain_litellm.ChatLiteLLM`) as the LLM interface, giving access to 100+ providers via LiteLLM's model-prefix routing

This stack works well for provider-agnostic deployments but carries several limitations:

1. **No native Gemini support.** Gemini models are accessed via LiteLLM's provider proxy, adding an indirection layer and losing access to Gemini-native features (grounding, thinking, streaming modes).
2. **Google ADK is the preferred framework for Gemini-first agents** in the broader Accenture AI ecosystem. Teams that want to build on Vertex AI or Google AI Studio have a first-class SDK (`google-adk`) with built-in session management, tool discovery, and A2A protocol support.
3. **Framework lock-in at generation time.** The original system generated only one type of agent, making it impossible to choose a different framework without forking the service.

There was a need to support Google ADK as an alternative agent framework while keeping the LangGraph path fully intact for teams that do not need Gemini-native features.

---

## Decision

We introduce a **parallel framework abstraction** controlled by a single `agent_framework` flag on the create request.

- `"langgraph"` (default) — generates agents using LangGraph + LangChain-LiteLLM, unchanged from before.
- `"adk"` — generates agents using Google ADK (`google-adk>=1.0.0`), with native Gemini support and LiteLlm fallback for non-Gemini providers.

The flag defaults to `"langgraph"`, so all existing callers are unaffected by this change.

### How it works

The implementation follows the same template-based code generation pattern used by the existing LangGraph path:

```
agent_framework="adk"
        │
        ▼
builder.create_agent()
        │
        ├── render_agent_to_memory(config, framework="adk")
        │         └── walks templates-adk/ instead of templates/
        │
        ├── build_tools_content_adk()
        │         └── plain Python functions (no @tool decorator)
        │
        └── build_replacements(config, framework="adk")
                  └── swaps DEFAULT_ADK_AGENT_DEPENDENCIES
                      (google-adk replaces langgraph + langchain-litellm)
```

The generated ADK agent code:

```
generated-agent/
├── app/
│   ├── agent.py          # ADKAgent — google.adk.agents.Agent + Runner
│   ├── agent_executor.py # ADKAgentExecutor — implements a2a-sdk AgentExecutor
│   ├── agent_config.py   # identical to LangGraph version (config constants)
│   ├── __main__.py       # FastAPI + A2A routes (imports ADKAgent/ADKAgentExecutor)
│   └── tools.py          # plain Python functions, no @tool decorator
├── tests/
│   └── test_agent.py     # smoke tests mocking Runner and InMemorySessionService
├── Dockerfile
├── pyproject.toml        # google-adk>=1.0.0 replaces langgraph/langchain-litellm
└── docker-compose.yml    # includes GOOGLE_API_KEY / GOOGLE_CLOUD_* env vars
```

The A2A serving layer (`a2a-sdk==1.0.3`) is identical in both paths. Both frameworks expose the same AgentCard and JSON-RPC surface, meaning the Build → Deploy → LiteLLM registration pipeline is completely reused.

### Model routing in ADK agents

ADK natively handles Gemini model strings. For any other provider, the generated agent uses ADK's built-in `LiteLlm` wrapper:

```python
if model_name.startswith("gemini"):
    model = model_name            # native ADK path
else:
    from google.adk.models.lite_llm import LiteLlm
    model = LiteLlm(model=model_name)  # same LiteLLM prefix syntax
```

This means ADK agents can still target Bedrock, Azure OpenAI, Anthropic, or any other LiteLLM-supported provider — they just use the ADK runner instead of LangGraph for the agent loop.

### Tool definition differences

| | LangGraph agents | ADK agents |
|---|---|---|
| Tool definition | `@tool` decorator (LangChain) | Plain Python function |
| Schema source | `@tool` introspection | Function signature + docstring |
| Import | `from langchain_core.tools import tool` | None required |
| TOOLS list | `[decorated_fn, ...]` | `[plain_fn, ...]` |

Both lists are passed identically to the agent constructor; only the builder's `build_tools_content_*` function differs.

---

## Alternatives Considered

### 1. Single unified template with conditional blocks
Render different sections of the same template based on a flag. Rejected because Python's `string.Template` only supports simple substitution — conditional logic would require switching to Jinja2 or a custom renderer. The complexity gain is not worth it.

### 2. New `/create-adk` endpoint
Add a separate HTTP endpoint for ADK agent creation. Rejected because:
- Request/response schemas are identical; only the generated code differs.
- A flag on the existing endpoint is less surface area for callers and easier to document.
- It avoids duplicating error handling, auth, and S3 logic.

### 3. Replace LangGraph with ADK entirely
Migrate all agents to ADK. Rejected because:
- Breaks existing agents without a transition path.
- LangGraph has superior multi-provider story via LiteLLM (no special casing for Gemini vs. non-Gemini).
- Some teams have operational familiarity with LangGraph tooling and debugging.

### 4. Inject framework as a config field (inside `config.agent`)
Store the framework choice inside the agent config object rather than as a top-level request field. Rejected because `config` is validated against a strict schema (`Config` model) — adding framework there conflates deployment intent with agent configuration. The create request is the right place for generation options.

---

## Consequences

### Positive
- Teams building Gemini-first agents get a first-class framework with native Gemini support, grounding, and Google Cloud integration.
- Zero breaking changes. All existing create requests continue to produce LangGraph agents.
- The Build → Deploy → LiteLLM registration pipeline is fully reused; no changes to the Build Service or Deploy Service.
- Tool definitions in ADK agents are simpler (plain functions) and easier for non-LangChain developers to implement.
- Both agent types expose the same A2A surface, so Integration Hub and LiteLLM interact with them identically.

### Negative / Trade-offs
- **Two template directories to maintain.** Changes to shared structure (e.g., A2A executor pattern, health endpoint, Dockerfile) must be applied to both `templates/` and `templates-adk/`. This is mitigated by the fact that the framework-agnostic files (Dockerfile, docker-compose, pyproject.toml, agent_config.py) are structurally identical — divergence is intentional and limited to the `agent.py` / `agent_executor.py` / `__main__.py` / `test_agent.py` files.
- **ADK session management is in-process.** `InMemorySessionService` ties session history to the running container instance. This matches the LangGraph path's in-process history dict but means neither framework supports horizontal scaling with session affinity out of the box.
- **Google ADK is a younger SDK** than LangGraph. The `google.adk.models.lite_llm.LiteLlm` wrapper and the `Runner.run_async()` async generator API are not yet as battle-tested. Pin `google-adk>=1.0.0` and monitor for breaking API changes in minor releases.

---

## Files Changed

| File | Change |
|---|---|
| `src/services/adaptive_agents/templates-adk/` | New directory — 11 ADK template files |
| `src/services/adaptive_agents/builder.py` | `ADK_TEMPLATE_DIR`, `DEFAULT_ADK_AGENT_DEPENDENCIES`, `build_tools_content_adk`, `render_tool_adk`; `framework` param on `render_agent`, `render_agent_to_memory`, `build_replacements`, `create_agent`; Google credentials in `build_env_content` / `build_env_example_content` |
| `src/services/adaptive_agents/models.py` | `agent_framework: Literal["langgraph", "adk"]` field on `CreateAgentRequest` and `CreateFromAgentCardRequest` |
| `src/app/api/v1/adaptive_agents.py` | Forward `agent_framework` to `builder.create_agent()` in both `/create` and `/create-from-agentcard` endpoints |

---

## Usage Example

```json
POST /v1/adaptive-agents/create
{
  "config": {
    "agent": {
      "id": "gemini_weather_agent",
      "domain": "weather",
      "name": "Gemini Weather Agent",
      "description": "Provides weather forecasts using Gemini."
    },
    "server": { "public_host": "agents.example.com", "port": 8000 },
    "skills": [{
      "id": "weather_forecast",
      "name": "Weather Forecast",
      "description": "Retrieve current weather and forecasts.",
      "tags": ["weather", "forecast"],
      "examples": ["What's the weather in London?"]
    }],
    "runtime": {
      "system_prompt": "You are a helpful weather assistant."
    },
    "runtime_secrets": {
      "LLM_MODEL": "gemini-2.0-flash",
      "GOOGLE_API_KEY": "your-google-ai-studio-key"
    }
  },
  "agent_framework": "adk"
}
```

The response shape is identical to the LangGraph path. The generated tarball on S3 contains `google-adk`-based agent code ready for the existing Build and Deploy pipeline.
