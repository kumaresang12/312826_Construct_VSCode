# ADR-0004: Google ADK Supply Chain Agent Runtime Implementation and Fable 5 Compatibility

**Status:** Accepted  
**Date:** 2026-07-05  
**Branch:** feat/RIAI-7963-comparable-agent-frameworks  
**Authors:** ASL / Adaptive Agents

---

## Context

The supply chain adaptive agent was created and deployed through the existing ASL adaptive-agent pipeline using the Google ADK runtime path. The deployment and transport layers were healthy, but inference failed initially when using Fable 5 through LiteLLM.

Observed runtime failure:

- a2a.utils.errors.InternalError
- litellm.exceptions.UnsupportedParamsError
- Message: claude-fable-5 does not support temperature=0. Only temperature=1 is supported.

At the same time, the following were confirmed healthy:

- Kubernetes deployment rollout and pod readiness
- Service routing and endpoint resolution
- A2A JSON-RPC request/response transport on /
- Runtime health endpoint on /health

This isolated the issue to provider/model parameter compatibility during inference, not to agent generation, deployment, or A2A transport.

---

## Decision

We use the same parallel framework abstraction used in Raksha's ADR and apply it clearly to this supply chain agent decision.

- "langgraph" (default) generates agents using LangGraph + LangChain-LiteLLM, unchanged.
- "adk" generates agents using Google ADK, with native Gemini handling and LiteLlm routing for non-Gemini providers.

For this supply chain agent, we explicitly choose the ADK path and keep the existing create/build/deploy interfaces unchanged.

- agent_framework="adk"
- LLM_MODEL=anthropic/claude-fable-5
- LITELLM_DROP_PARAMS=true

This keeps the generated ADK runtime architecture intact while resolving Fable 5 parameter compatibility at runtime.

### How it works

The implementation follows the same template-based code generation pattern used by the existing LangGraph path.

Framework selection and generation flow:

```mermaid
flowchart TD
  A[agent_framework = adk] --> B[builder.create_agent]
  B --> C[render_agent_to_memory]
  C --> C1[walk templates-adk]
  B --> D[build_tools_content_adk]
  D --> D1[plain Python tools]
  B --> E[build_replacements]
  E --> E1[ADK deps + runtime defaults]
  B --> F[Build and Deploy pipeline]
```

```text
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

Exact mapping to this supply chain agent implementation:

- agent_framework="adk" is selected for the supply chain agent create flow.
- builder.create_agent() renders ADK runtime artifacts from templates-adk for this agent.
- render_agent_to_memory(config, framework="adk") generates app/agent.py, app/agent_executor.py, app/agent_config.py, app/__main__.py, and tests/test_agent.py.
- build_tools_content_adk() generates plain Python supply chain tool functions used by the runtime TOOLS list.
- build_replacements(config, framework="adk") injects ADK dependency set and runtime defaults, including MODEL_TEMPERATURE=0.
- At deploy/runtime stage for this agent, compatibility settings are applied:
  - LLM_MODEL=anthropic/claude-fable-5
  - LITELLM_DROP_PARAMS=true

The generated ADK supply chain agent runtime code is structured as:

Generated ADK runtime layout:

```mermaid
flowchart TD
  A[generated-agent] --> B[app]
  A --> C[tests]
  A --> D[Dockerfile]
  A --> E[pyproject.toml]
  A --> F[docker-compose.yml]
  B --> B1[agent.py]
  B --> B2[agent_executor.py]
  B --> B3[agent_config.py]
  B --> B4[__main__.py]
  B --> B5[tools.py]
  C --> C1[test_agent.py]
```

```text
generated-agent/
|-- app/
|   |-- agent.py          # ADKA2AAgent (ADK-first, LiteLLM fallback)
|   |-- agent_executor.py # ADKA2AAgentExecutor (a2a-sdk AgentExecutor)
|   |-- agent_config.py   # runtime constants, model and timeout settings
|   |-- __main__.py       # FastAPI + AgentCard + A2A JSON-RPC routes
|   `-- tools.py          # supply chain tool functions
|-- tests/
|   `-- test_agent.py     # runtime smoke tests
|-- Dockerfile
|-- pyproject.toml        # includes google-adk and litellm dependencies
`-- docker-compose.yml
```

The A2A serving layer (a2a-sdk==1.0.3) is identical to the existing platform path. Build -> Deploy -> LiteLLM registration is fully reused.

### Model routing in this supply chain ADK agent

ADK natively handles Gemini model strings. For non-Gemini providers, the generated agent uses ADK's LiteLlm wrapper:

Model routing behavior:

```mermaid
flowchart TD
  A[model_name] --> B{starts with gemini?}
  B -->|Yes| C[Use native ADK model path]
  B -->|No| D[Use ADK LiteLlm wrapper]
  D --> E[Route via LiteLLM provider syntax]
  E --> F[Anthropic Fable 5 in this ADR]
```

```python
if model_name.startswith("gemini"):
  model = model_name
else:
  from google.adk.models.lite_llm import LiteLlm
  model = LiteLlm(model=model_name)
```

For this supply chain ADR, routing is configured as:

- `LLM_MODEL=anthropic/claude-fable-5`
- `LITELLM_DROP_PARAMS=true`

### Tool definition behavior in this implementation

| | LangGraph template path | ADK supply chain path |
|---|---|---|
| Tool definition style | `@tool` decorator | Plain Python function |
| Schema source | Decorator introspection | Function signature + docstring |
| Runtime consumption | LangGraph ReAct loop | Google ADK Agent + Runner |
| TOOLS wiring | Decorated callables list | Plain callables list |

Both tool styles preserve the same A2A external contract. Only framework-side tool ingestion differs.

### Runtime architecture

```mermaid
flowchart LR
    A[ASL Control Plane] --> B[Build Service]
    B --> C[Generated ADK Runtime]
    A --> D[Deploy Service POST /deploy]
    D --> E[Kubernetes Deployment + Service]
    E --> F[ADK Runtime FastAPI]
    F --> G[A2A JSON-RPC Handler]
    G --> H[ADKA2AAgentExecutor]
    H --> I[ADKA2AAgent]
    I --> J[Google ADK Runner]
    J --> K[LiteLLM]
    K --> L[Anthropic Claude Fable 5]
    D --> M[LiteLLM Agent Registration /v1/agents]
```

### Request/response flow

```mermaid
sequenceDiagram
    participant U as User/Test Script
    participant S as K8s Service
    participant R as ADK Runtime (FastAPI)
    participant X as A2A Executor
    participant A as ADK Agent
    participant L as LiteLLM
    participant M as Fable 5

    U->>S: POST / (JSON-RPC SendMessage)
    S->>R: Forward to pod:8000
    R->>X: RequestContext + TaskUpdater
    X->>A: stream(query, context_id)
    A->>A: Add to conversation history
    A->>A: Try ADK runner path
    A->>L: Completion call (ADK LiteLlm wrapper or fallback)
    L->>M: Provider request
    M-->>L: Model response
    L-->>A: Text response
    A-->>X: A2A envelope
    X-->>R: Complete/requires_input event
    R-->>U: HTTP 200 JSON-RPC result
```

### Technical implementation details

1. Runtime boot and endpoint exposure
- FastAPI app is built with A2A routes on / and health on /health.
- Agent card routes are generated for discovery and registration.
- Required environment variables are validated before startup.

2. A2A execution model
- ADKA2AAgentExecutor manages task lifecycle with TaskUpdater.
- States progress through submitted -> working -> complete or requires_input.
- Error handling includes auth and timeout failure paths.

3. ADK-first inference path
- ADKA2AAgent.stream() stores context history per context_id.
- Runtime attempts _run_with_adk() first.
- If ADK path fails/unavailable, _run_with_litellm() fallback is used.
- Output is normalized into A2A completion/input-required envelope.

4. Deploy implementation
- Deploy service verifies backend and image, applies namespace/config/secret/deployment/service, and waits readiness.
- Deployment template wires envFrom (ConfigMap + Secret) and probes on /health.
- Service is ClusterIP targeting runtime port 8000.

5. Fable 5 compatibility behavior
- Generated defaults include MODEL_TEMPERATURE=0.
- Fable 5 rejects that parameter unless unsupported params are dropped.
- LITELLM_DROP_PARAMS=true is required for this profile under current defaults.

---

## Alternatives Considered

### 1. Single unified template with conditional blocks
Render different framework sections in one template. Rejected because current builder template rendering is simple substitution; adding conditional templating would increase complexity for low gain.

### 2. New /create-adk endpoint
Add a dedicated endpoint only for ADK creation. Rejected because request/response shape is unchanged and a framework flag keeps API surface smaller while reusing existing validation and pipeline logic.

### 3. Replace LangGraph with ADK entirely
Migrate all agents to ADK. Rejected because it would break existing teams using LangGraph path and remove a stable multi-provider baseline.

### 4. Put framework selection inside config.agent
Store framework in config body rather than request field. Rejected because framework is a generation-time concern and should remain an explicit create/deploy option.

### 5. Keep ADK but remove Fable 5 compatibility override
Run ADK with Fable 5 and no compatibility setting. Rejected because observed runtime failures show UnsupportedParamsError unless unsupported params are dropped.

---

## Consequences

### Positive

- Supply chain ADK runtime works end-to-end in Kubernetes with A2A transport.
- Existing build/deploy pipeline is reused without architectural changes.
- Fable 5 inference succeeds after compatibility flag update.
- Test harness now supports service-mode auto port-forward and stable validation flow.

### Negative / Trade-offs

- Unsupported params are dropped silently when LITELLM_DROP_PARAMS=true.
- Fine-grained sampling controls may vary by provider/model.
- Compatibility behavior remains operationally configured rather than template-encoded.

---

## Goal #1 Evaluation Matrix (Google ADK Only)

This matrix is intentionally scoped to Google ADK runtime behavior in this ADR.
Other frameworks are marked as N/E (not evaluated in this decision record).

| Evaluation Criteria | Google ADK | LangGraph | OpenAI Agents SDK | Microsoft Semantic Kernel / Agent Framework | Notes / Observations |
|---|---|---|---|---|---|
| Development Experience (with LiteLLM) | Supported with customization | N/E | N/E | N/E | Required setting LITELLM_DROP_PARAMS=true for Fable 5 due to unsupported temperature=0. |
| Docker / Kubernetes Deployment Ease | Supported | N/E | N/E | N/E | Build and deployment succeeded; health endpoint remained stable across rollouts. |
| A2A Compliance | Supported | N/E | N/E | N/E | A2A JSON-RPC endpoint reachable; request/response contract valid. |
| LiteLLM Effectiveness | Supported with customization | N/E | N/E | N/E | LiteLLM routing worked after dropping unsupported params for Fable 5. |
| Overall Portability / Lock-in Risk | Medium | N/E | N/E | N/E | ADK path remains portable via LiteLLM model aliases but requires provider-specific parameter handling. |
| Total Friction / Pain Points | Medium | N/E | N/E | N/E | Main friction was model-parameter mismatch (temperature). Tooling and deployment flow otherwise smooth. |
| Overall Score (Weighted) | 7.5 / 10 | N/E | N/E | N/E | Score reflects successful runtime with one required compatibility override. |

---

## Goal #1 Experiment Plan (ADK Only)

Use these experiments to reproduce and validate every matrix row for Google ADK.

### 1) Development Experience (with LiteLLM)

**Objective:** Verify ADK agent can invoke LiteLLM-backed Anthropic models with minimal runtime changes.

**Experiment:**
1. Set LLM_MODEL=anthropic/claude-fable-5.
2. Run test prompt and capture failure.
3. Enable LITELLM_DROP_PARAMS=true.
4. Re-run test prompt and confirm success.

**Pass criteria:**
- Failure before compatibility flag includes UnsupportedParamsError for temperature.
- Success after flag returns valid business response text.

### 2) Docker / Kubernetes Deployment Ease

**Objective:** Verify create/build/deploy artifacts run reliably in Kubernetes.

**Experiment:**
1. Trigger deployment rollout.
2. Verify pod readiness and service endpoint.
3. Execute health checks before and after runtime env changes.

**Pass criteria:**
- Deployment rollout completes successfully.
- Pod remains Running and /health returns HTTP 200.

### 3) A2A Compliance

**Objective:** Confirm generated ADK runtime maintains A2A JSON-RPC compatibility.

**Experiment:**
1. Send SendMessage JSON-RPC request via the test script.
2. Validate response shape includes expected A2A result envelope.

**Pass criteria:**
- HTTP response is 200.
- Response contains valid A2A task/message structure.

### 4) LiteLLM Effectiveness

**Objective:** Validate LiteLLM model routing and provider integration.

**Experiment:**
1. Set model alias to Fable 5.
2. Verify LiteLLM logs report Anthropic provider and selected model alias.
3. Confirm business response output after compatibility override.

**Pass criteria:**
- Logs show provider/model routing for Fable 5 via Anthropic.
- Prompt completes with non-error response.

### 5) Overall Portability / Lock-in Risk

**Objective:** Evaluate how much provider-specific logic is needed.

**Experiment:**
1. Compare runtime behavior for two model aliases (for example Sonnet vs Fable 5) using same agent code.
2. Record additional flags or env changes required per alias.

**Pass criteria:**
- Same runtime code works across aliases with env-only adjustments.
- Any provider-specific flags are documented as operational configuration, not code fork.

### 6) Total Friction / Pain Points

**Objective:** Quantify operational friction during end-to-end validation.

**Experiment:**
1. Track iteration count from first failed inference to stable success.
2. Categorize failures (auth, model not found, unsupported params, connectivity).
3. Capture final minimal command set for successful run.

**Pass criteria:**
- Pain points captured with root cause and corrective action.
- Repeatable command sequence documented for future runs.

### 7) Overall Score (Weighted)

**Objective:** Produce a defendable summary score for ADK under Goal #1.

**Experiment:**
1. Assign weights agreed by stakeholders.
2. Score each criterion based on experiment evidence.
3. Calculate weighted total and include rationale.

**Pass criteria:**
- Score table is traceable to experiment artifacts.
- Reviewers can reproduce score from recorded evidence.

---

## Files Changed

| File | Change |
|---|---|
| auxiliary-services-layer/src/services/adaptive_agents/test_agent_run.py | Enhanced test harness with service-mode port-forward, prompt aliases, response extraction, and cleanup behavior |
| auxiliary-services-layer/scripts/test_agent_run.sh | Added one-command wrapper defaults for service mode and direct URL override |
| auxiliary-services-layer/LOCAL_MINIKUBE_SETUP.md | Added runtime test guidance and URL-sharing/testing notes |
| README.md | Added pointer to adaptive-agent testing flow |
| auxiliary-services-layer/docs/adr/0004-fable5-runtime-compatibility.md | This ADR: architecture, flow, compatibility decision, evaluation matrix, and testing evidence |

---

## Usage Example

### Deploy-time compatibility update

```bash
kubectl set env deployment/adk-supply-chain-agent-01-deployment \
  -n adaptive-agents \
  LLM_MODEL=anthropic/claude-fable-5 \
  LITELLM_DROP_PARAMS=true

kubectl rollout restart deployment/adk-supply-chain-agent-01-deployment -n adaptive-agents
kubectl rollout status deployment/adk-supply-chain-agent-01-deployment -n adaptive-agents
```

### Test the deployed supply chain agent

```bash
/Users/s.chavali/Library/CloudStorage/OneDrive-Accenture/Desktop/ASL_RAI/.venv-1/bin/python \
  auxiliary-services-layer/src/services/adaptive_agents/test_agent_run.py \
  --service adk-supply-chain-agent-01-service \
  --namespace adaptive-agents \
  --prompt "Give 3 actions to reduce delayed shipments." \
  --timeout 60
```

The command returns a business response and HTTP 200 when runtime compatibility settings are correct.

---

## Testing Output Evidence (Captured)

### Command executed

```bash
/Users/s.chavali/Library/CloudStorage/OneDrive-Accenture/Desktop/ASL_RAI/.venv-1/bin/python \
  auxiliary-services-layer/src/services/adaptive_agents/test_agent_run.py \
  --service adk-supply-chain-agent-01-service \
  --namespace adaptive-agents \
  --prompt "Give 3 actions to reduce delayed shipments." \
  --timeout 60
```

### Output (sanitized from terminal wrap)

```text
[port-forward] kubectl port-forward service/adk-supply-chain-agent-01-service <auto-port>:8000 -n adaptive-agents
[port-forward] ready -> http://127.0.0.1:<auto-port>

Sending to: http://127.0.0.1:<auto-port>
Prompt:     Give 3 actions to reduce delayed shipments.

------------------------------------------------------------
1. Diversify carriers and add backup routing to reduce single-lane dependency.
2. Improve demand forecasting and add safety lead-time buffers.
3. Implement real-time tracking with exception alerts for proactive intervention.
------------------------------------------------------------

HTTP status: 200
[port-forward] closed
```

### Evidence summary

- A2A transport path successful over service-mode port-forward.
- Runtime returned non-error business content for the supply chain scenario.
- Final HTTP status is 200, confirming successful end-to-end inference.
