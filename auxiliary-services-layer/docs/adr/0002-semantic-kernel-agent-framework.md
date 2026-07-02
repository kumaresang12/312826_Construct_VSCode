---
status: "accepted"
date: 2026-07-01
decision-makers: Nitin Joseph
---

# Use Microsoft Semantic Kernel as the Agent Framework for Comparable Agent Evaluation

## Context and Problem Statement

The adaptive agents platform currently generates agents using LangGraph (`create_react_agent` + `langchain-litellm`) as the sole reasoning framework. As part of a multi-framework evaluation (Story 1: Build Comparable Agents), an equivalent agent must be built using Microsoft Semantic Kernel so that deployment ease, LiteLLM integration, A2A interoperability, AgentCore compatibility, and Azure deployment feasibility can be scored against the same baseline.

The question is: **how should the Semantic Kernel agent be structured so that it produces the same observable A2A behaviour as the existing LangGraph template, while remaining idiomatic to SK's own patterns?**

## Decision Drivers

* The generated agent must expose an identical A2A JSON-RPC interface (`AgentCard`, `AgentSkill`, `/health`, streaming support) so the build and deploy services require zero changes.
* LiteLLM must remain in the model integration path to satisfy the "LiteLLM Effectiveness" evaluation criterion — SK has no embedded library equivalent, so the dev01 LiteLLM proxy is used instead.
* Tool auto-invocation (the ReAct-style think → call tool → observe loop) must be handled by the framework, not hand-coded.
* The implementation must use SK natively. SK 1.43.1 does not accept `base_url` directly on `OpenAIChatCompletion`; the correct API is `async_client=AsyncOpenAI(api_key=..., base_url=...)` which SK documents as the standard path for custom endpoints.
* Only the `templates/` directory changes; build and deploy services are untouched.

## Decision Outcome

**Full SK template** — `SemanticKernelA2AAgent` backed by SK `Kernel`, `ChatCompletionAgent`, `ToolsPlugin` with `FunctionChoiceBehavior.Auto()`, `ChatHistory` per context, `FUNCTION_INVOCATION` + `AUTO_FUNCTION_INVOCATION` filters for error handling, and OpenTelemetry wired at startup for native observability.

### Consequences

* Good, because `FunctionChoiceBehavior.Auto()` provides the full tool auto-invocation loop natively — no manual ReAct implementation needed.
* Good, because `FUNCTION_INVOCATION` filter gives structured per-tool error logging and a retry path (SK ships `retry_with_filters.py` sample); no retry exists in the LangGraph baseline.
* Good, because `AUTO_FUNCTION_INVOCATION` filter allows early termination of the tool loop when a desired result is reached.
* Good, because OpenTelemetry emits `gen_ai.*` spans, function duration histograms, and token usage counters with zero custom instrumentation code — activated by a single env var (`SEMANTICKERNEL_EXPERIMENTAL_GENAI_ENABLE_OTEL_DIAGNOSTICS`).
* Good, because routing through the shared dev01 LiteLLM proxy (rather than embedding `langchain-litellm` per-container) is architecturally cleaner.
* Good, because `agent_executor.py`, `__main__.py`, `agent_config.py`, `Dockerfile`, and `docker-compose.yml` templates are unchanged or require only a class-name substitution.
* Bad, because in-memory `ChatHistory` is lost on process restart — same limitation as the LangGraph template; acceptable for Story 1.
* Bad, because `LLM_API_BASE` must be explicitly set — `build_env_content()` in `builder.py` must default this value for SK agents, unlike the LangGraph template where it defaults to `None`.
* Bad, because `OpenAIChatCompletion` in SK 1.43.1 does not accept `base_url` as a constructor argument. The custom endpoint must be injected via `async_client=AsyncOpenAI(api_key=..., base_url=...)`. This is the correct SK API but is not prominently documented — discovered at runtime.

### Confirmation

The implementation is compliant if:
1. `docker-compose up --build` succeeds for a generated SK agent.
2. `GET /health` returns `200` with `agent_id` and `skills`.
3. `POST /` with a valid A2A JSON-RPC `SendMessage` payload returns a `completed` or `input_required` response.
4. A multi-turn conversation maintains context across two sequential requests using the same `context_id`.

## Architecture

```mermaid
graph TD
    A[A2A Client\nJSON-RPC POST /] --> B[FastAPI Server\n__main__.py]
    B --> C[DefaultRequestHandler\na2a-sdk]
    C --> D[SKA2AAgentExecutor\nagent_executor.py]
    D --> E[SemanticKernelA2AAgent\nagent.py]

    subgraph SK Runtime
        E --> F[SK Kernel]
        F --> G[OpenAIChatCompletion\nConnector]
        F --> H[ToolsPlugin\ntools.py]
        G -->|FunctionChoiceBehavior.Auto| H
        H -->|tool result| G
    end

    G --> I[LiteLLM Proxy\ndev01 / localhost:4000]
    I --> J[LLM Provider\nBedrock / Azure / OpenAI]

    E --> K[ChatHistory\nper context_id\nin-memory]

    D --> L[TaskUpdater\nA2A task state machine]
    L -->|SUBMITTED → WORKING\n→ COMPLETED / INPUT_REQUIRED / ERROR| A
```

## Implementation Changelist

| File | Change |
|---|---|
| `templates/app/agent.py.tmpl` | Full rewrite — `SemanticKernelA2AAgent` with SK `Kernel`, `OpenAIChatCompletion`, `ToolsPlugin`, `ChatCompletionAgent`, `invoke()`, `ChatHistory` |
| `templates/app/tools.py` (generated) | `build_tools_content_sk()` in `builder.py` — `KernelPlugin` class with `@kernel_function` methods instead of flat `@tool` functions |
| `templates/pyproject.toml.tmpl` | Swap `langchain-litellm` + `langgraph` → `semantic-kernel` |
| `builder.py` | Add `build_tools_content_sk()`, update `DEFAULT_AGENT_DEPENDENCIES`, set `LLM_API_BASE` default in `build_env_content()` |
| `templates/app/agent_executor.py.tmpl` | Rename `LangGraphA2AAgentExecutor` → `SKA2AAgentExecutor`, import new agent class |
| `templates/app/__main__.py.tmpl` | Add OTel setup (`set_up_logging`, `set_up_tracing`, `set_up_metrics`) called at startup; rename executor class reference |
| `templates/pyproject.toml.tmpl` | Add `opentelemetry-sdk`, `opentelemetry-exporter-otlp` alongside `semantic-kernel` |
| All other template files | Unchanged |

## More Information

* Branch: `feat/RIAI-7966-semantic-kernel-agents` (based on `feat/RIAI-7706-target-env-abstraction`)
* Parallel track ADR: `0001-google-adk-parallel-agent-framework.md` (Raksha Ramkumar, `feat/RIAI-7963-Google-ADK-spike`)
* SK Filters and OTel upgrade path: documented in `semantic-kernel` docs under "Enterprise Readiness → Filters" and "Observability → Telemetry with Console"
* LiteLLM proxy internal URL (EKS): `http://litellm.litellm.svc.cluster.local:4000`
* LiteLLM proxy local URL (docker-compose): `http://host.docker.internal:4000`
