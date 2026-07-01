# ADR-001: Supply Chain Planning Agent Architecture

**Date:** 2026-06-30  
**Status:** Accepted

---

## Context

Supply chain teams need to quickly assess inventory health, stockout risk, and inventory coverage (days of supply) from raw inputs like current inventory, forecast demand, and daily demand. Doing this manually is error-prone and slow. An automated, conversational agent can apply business rules consistently and explain results in plain language.

## Decision

Build a **Supply Chain Planning Agent** using **Google ADK (Agent Development Kit)** backed by **Claude (via LiteLLM)** as the reasoning model, with purpose-built Python tools for calculations.

### Architecture Overview

```
main.py  (entry point)
  └── InMemoryRunner (Google ADK)
        └── SupplyChainPlannerAgent  (agent.py)
              ├── Model: Claude Opus 4 via LiteLLM
              └── Tools (tools.py)
                    ├── calculate_stockout_risk()
                    └── calculate_days_of_supply()
```

### Key Components

| Component | Technology | Responsibility |
|---|---|---|
| Orchestration | Google ADK `InMemoryRunner` | Manages agent lifecycle and message routing |
| Agent | `google.adk.agents.Agent` | Interprets user input, calls tools, synthesizes response |
| LLM | `anthropic/claude-opus-4-8` via `LiteLlm` | Natural language reasoning and tool-call decisions |
| Tool: Stockout Risk | Pure Python function | Computes shortage and labels risk HIGH/LOW |
| Tool: Days of Supply | Pure Python function | Divides current inventory by daily demand rate |
| Entry Point | `asyncio` + CLI prompts | Collects three inputs; runs agent via `runner.run_debug` |

### Tool Contracts

**`calculate_stockout_risk(inventory, forecast_demand)`**
- `shortage = forecast_demand - inventory`
- Returns `{ "risk": "HIGH" | "LOW", "shortage": int }`

**`calculate_days_of_supply(inventory, daily_demand)`**
- Returns `{ "days_of_supply": float }`
- Guards against division by zero (returns 0 when `daily_demand <= 0`)

### Agent Instruction Policy

The agent is explicitly instructed to:
1. Always use `calculate_stockout_risk` — never compute manually.
2. Always use `calculate_days_of_supply` — never compute manually.
3. Summarise findings in business language.
4. End with a clear, actionable recommendation.

---

## Request / Data Flow

The following sequence describes a single CLI invocation:

```
User (CLI)
  │  inventory, forecast_demand, daily_demand
  ▼
main.py  ──asyncio.run()──►  InMemoryRunner.run_debug(query)
                                        │
                              ┌─────────▼─────────┐
                              │  SupplyChainPlanner│
                              │       Agent        │
                              │  (Claude Opus 4)   │
                              └─────────┬──────────┘
                                        │ tool_call: calculate_stockout_risk
                                        ▼
                              ┌─────────────────────┐
                              │  tools.py            │
                              │  stockout_risk()     │◄── deterministic Python
                              └─────────┬────────────┘
                                        │ { risk, shortage }
                                        ▼
                              ┌─────────────────────┐
                              │  tools.py            │
                              │  days_of_supply()    │◄── deterministic Python
                              └─────────┬────────────┘
                                        │ { days_of_supply }
                                        ▼
                              Agent synthesises both
                              tool results into natural
                              language recommendation
                                        │
  User (CLI) ◄────────────────────────-┘
           (printed response)
```

---

## Layer Responsibilities

```
┌──────────────────────────────────────────────────────┐
│  Presentation Layer                                   │
│  main.py — CLI input loop, asyncio entry point       │
│  test_claude.py — bare LiteLLM smoke test            │
└──────────────────────────┬───────────────────────────┘
                           │
┌──────────────────────────▼───────────────────────────┐
│  Orchestration Layer                                  │
│  Google ADK InMemoryRunner                           │
│  - Session management (in-memory, single-turn)       │
│  - Tool-call routing (LLM ↔ Python functions)        │
│  - run_debug() trace output                          │
└──────────────────────────┬───────────────────────────┘
                           │
┌──────────────────────────▼───────────────────────────┐
│  Agent / Reasoning Layer                              │
│  agent.py — SupplyChainPlannerAgent                  │
│  - Model: claude-opus-4-8 via LiteLlm adapter        │
│  - System prompt enforces tool-first policy          │
│  - Registered tools: stockout_risk, days_of_supply   │
└──────────────────────────┬───────────────────────────┘
                           │
┌──────────────────────────▼───────────────────────────┐
│  Business Logic Layer                                 │
│  tools.py — pure Python, no I/O, no external deps    │
│  - calculate_stockout_risk(inventory, forecast)      │
│  - calculate_days_of_supply(inventory, daily_demand) │
│  - Unit-tested independently in test_tools.py        │
└──────────────────────────────────────────────────────┘
```

---

## Dependency Graph

```
main.py
  ├── google.adk.runners  (InMemoryRunner)
  └── agent.py
        ├── google.adk.agents  (Agent)
        ├── google.adk.models / litellm  (LiteLlm)
        └── tools.py  (calculate_stockout_risk, calculate_days_of_supply)

test_tools.py
  └── tools.py

test_agent.py
  └── agent.py

test_claude.py
  └── litellm  (direct, no ADK — used as LLM smoke test)
```

Key constraint: `tools.py` has **zero external dependencies** — it is fully isolated from the LLM and ADK layers, making it safe to unit-test and reuse independently.

---

## LiteLLM Adapter Pattern

`agent.py` uses `LiteLlm` as an adapter so the agent is not bound to the Anthropic SDK directly:

```
Agent (ADK)
    └── LiteLlm(model="anthropic/claude-opus-4-8")
              └── LiteLLM unified interface
                        └── Anthropic API  (or swap: OpenAI, Gemini, etc.)
```

`test_claude.py` validates the LiteLLM → Anthropic path independently of ADK, enabling faster feedback when debugging model connectivity vs. agent logic.

---

## Test Strategy

| Test File | Scope | What It Validates |
|---|---|---|
| `test_tools.py` | Unit | Tool return values for known inputs; edge cases (zero demand) |
| `test_agent.py` | Smoke | Agent object instantiates correctly; model and tools are registered |
| `test_claude.py` | Integration | LiteLLM ↔ Anthropic API round-trip; model returns a response |

Tests are intentionally layered — tool logic can be validated without any API key or network call.

---

## Alternatives Considered

| Alternative | Reason Rejected |
|---|---|
| Raw LLM call (no tools) | LLMs can hallucinate arithmetic; deterministic tools are safer for numerical decisions |
| Direct API call without ADK | ADK provides structured tool-calling, session management, and debug runners out of the box |
| OpenAI / other models | Claude was chosen for strong instruction-following and tool-use reliability; LiteLLM keeps the model layer swappable |
| Persistent session store | `InMemoryRunner` is sufficient for single-turn CLI use; can be upgraded to a persistent runner if multi-turn sessions are needed |

## Consequences

**Positive**
- Calculations are deterministic and auditable — tools are pure functions, trivially unit-testable (`test_tools.py`).
- The LLM layer is model-agnostic via LiteLLM; swapping models requires changing one string.
- ADK's `run_debug` provides full trace visibility during development.

**Negative / Trade-offs**
- `InMemoryRunner` does not persist state across runs; each CLI invocation is a fresh session.
- The CLI input loop (`main.py`) is synchronous and single-user; a web or API layer would be needed for production use.
- Model name (`claude-opus-4-8`) is hardcoded in `agent.py`; should be moved to configuration/environment variable before production deployment.

## Open Questions

- Should the agent support multi-turn dialogue (e.g., "what if demand drops by 20%")?
- Should thresholds for HIGH/LOW risk be configurable rather than hardcoded (currently: any shortage > 0 is HIGH)?
- Should a minimum days-of-supply threshold be added to the recommendation logic?

---

## Agent SDK Evaluation Matrix — Google ADK Findings

> **Scoring scale:** ✅ Strong (full marks)  ⚠️ Partial (half marks)  ❌ Blocker / Not validated (zero)
>
> Each score is backed by explicit evidence from the architecture, process flows, and code observations documented in this ADR.
> Columns for LangGraph, OpenAI Agents SDK, and Microsoft Semantic Kernel are left for parallel spike owners to complete using the same evidence-backed format.

---

### 1. Development Experience (with LiteLLM) — Weight: 15%  →  Score: 10/15

**Rating: ⚠️ Partial**

**Architecture evidence:**
- The *Layer Responsibilities* diagram shows a clean 4-layer separation. The agent definition in `agent.py` is minimal — `Agent(name, model, instruction, tools=[...])` — meaning the cognitive overhead of defining an agent is low.
- The *LiteLLM Adapter Pattern* section documents the try/except import shim required due to an unstable module path (`google.adk.models.lite_llm` vs `google.adk.models`). This is real friction encountered during the spike.
- The *Dependency Graph* shows `tools.py` has zero external dependencies — tool development is fully isolated from the LLM/ADK stack, which accelerates iteration.

**Process flow evidence:**
- The *Request / Data Flow* sequence shows that a tool call is resolved in 2 hops (Agent → tool → Agent). The pattern is straightforward and requires no boilerplate routing code.
- `run_debug()` in `main.py` exposes the full event stream to stdout, providing immediate visibility into what the agent is doing — a strong developer ergonomic.

**Friction observed:**
- Import shim for `LiteLlm` adds cognitive overhead and is a potential breakage point on ADK upgrades.
- Model name is hardcoded in `agent.py` (not env-driven), which is a setup friction for new developers cloning the repo.

---

### 2. Docker / Kubernetes Deployment Ease — Weight: 20%  →  Score: 10/20

**Rating: ⚠️ Partial**

**Architecture evidence:**
- The *Layer Responsibilities* diagram shows the Presentation Layer is a plain `asyncio` CLI process (`main.py`). There is no ADK-specific server process, daemon, or port binding — the runtime is a standard Python process.
- The *Dependency Graph* shows dependencies are `google-adk` + `litellm` + `anthropic` (via LiteLLM). These are standard pip packages — a `Dockerfile` with a `python:3.x` base image and `pip install` is sufficient.

**What works:**
- No ADK runtime daemon required — the container runs `python main.py` and exits. Straightforward to containerise.
- Stateless by design (`InMemoryRunner`): each container invocation is independent, making horizontal scaling trivial in principle.

**What is missing:**
- ADK provides **no official Docker image, Helm chart, or K8s operator**. All containerisation and orchestration manifests must be hand-authored.
- The CLI input loop (`input()` in `main.py`) is blocking and stdin-driven — this must be replaced with an HTTP/gRPC interface before the agent can run as a K8s workload. This is an architectural change, not just a config change.
- No health check endpoint, readiness probe, or graceful shutdown handling exists in the current implementation.

---

### 3. AgentCore Compatibility & Deployment — Weight: 20%  →  Score: 0/20

**Rating: ❌ Not validated**

**Architecture evidence:**
- The *Layer Responsibilities* diagram shows the Orchestration Layer uses `InMemoryRunner` — a local, single-process runner. ADK also exposes a `VertexAiRunner` targeting Google Cloud's Vertex AI Agent Engine, but **no AgentCore-compatible runner was identified or tested**.
- The *Alternatives Considered* section documents that `InMemoryRunner` was chosen for its simplicity for CLI use — not for deployment compatibility.

**Why this scored zero:**
- No AgentCore deployment was attempted in this spike.
- It is unclear whether ADK's `Runner` interface can be swapped for an AgentCore-compatible implementation without framework changes.
- A dedicated follow-up spike is required to validate this criterion before the framework decision can be made.

**Risk:** This is the highest-weighted criterion (20%) and the largest gap. The outcome of an AgentCore compatibility spike could materially change the overall score.

---

### 4. Azure Deployment Feasibility — Weight: 15%  →  Score: 8/15

**Rating: ⚠️ Partial**

**Architecture evidence:**
- The *Dependency Graph* shows no Google Cloud SDK dependency in the application code. `google-adk` is the framework; the agent itself does not call any GCP APIs.
- The *LiteLLM Adapter Pattern* shows the model layer routes through LiteLLM → Anthropic API (not Vertex AI). This means the model call is already cloud-agnostic and will work from any network with Anthropic API access, including Azure-hosted compute.

**What works on Azure:**
- The agent process can run on Azure Container Instances (ACI), Azure Kubernetes Service (AKS), or Azure App Service without modification to the agent or tools code.
- `ANTHROPIC_API_KEY` (stored in `.env`) is the only external dependency — straightforward to inject as an Azure Key Vault secret or ACI environment variable.

**What adds friction on Azure:**
- ADK's native deployment tooling (`gcloud`, Vertex AI Agent Engine) is GCP-specific. There is no `az`-compatible deployment path.
- No Azure-native observability integration (Azure Monitor, Application Insights) — would require custom instrumentation.
- If the team later wants to use an Azure-hosted model (Azure OpenAI), the LiteLLM model string would need updating — but this is a one-line change by design.

---

### 5. A2A Interoperability — Weight: 10%  →  Score: 5/10

**Rating: ⚠️ Partial**

**Architecture evidence:**
- The *Architecture Overview* shows a single `SupplyChainPlannerAgent` with two tools. ADK supports multi-agent patterns (sub-agents, sequential agents, parallel agents) natively within the ADK runtime — but this was not exercised in this spike.
- The *Dependency Graph* shows no inter-agent communication layer. The agent is self-contained.

**Within-ADK A2A:**
- ADK's `Agent` class supports a `sub_agents` parameter for hierarchical orchestration. A parent agent could delegate to `SupplyChainPlannerAgent` as a sub-agent within an ADK pipeline. This is a supported, documented pattern.

**Cross-framework A2A:**
- ADK has no built-in support for calling agents built in LangGraph, OpenAI Agents SDK, or Semantic Kernel.
- The emerging [A2A protocol (Google, 2025)](https://google.github.io/A2A/) defines a standard HTTP/JSON contract for cross-framework agent communication. ADK agents can expose an A2A-compatible endpoint, but this requires additional server-layer implementation not present in this spike.

---

### 6. Governance / Policy Integration — Weight: 10%  →  Score: 5/10

**Rating: ⚠️ Partial**

**Architecture evidence:**
- The *Agent Instruction Policy* section documents the system prompt as the primary governance mechanism. The agent is instructed to always use tools rather than compute manually — this is a soft policy enforced via natural language, not a hard guardrail.
- The *Test Strategy* table shows no governance-layer tests (no adversarial prompt tests, no output validation tests).

**What exists:**
- System prompt policy (tool-first, business-language output) is a lightweight form of behavioural governance.
- LiteLLM supports callback hooks (`success_callback`, `failure_callback`) that could be used to log all model I/O to an audit store — not implemented here but the integration point exists.

**What is missing:**
- No content filtering, PII detection, or output validation layer.
- No audit trail — model inputs/outputs are printed to stdout but not persisted.
- No role-based access control or prompt injection protection.
- ADK provides no built-in guardrails framework; this must be layered externally (e.g. Azure AI Content Safety, Guardrails AI, or custom middleware).

---

### 7. LiteLLM Effectiveness — Weight: 5%  →  Score: 5/5

**Rating: ✅ Strong**

**Architecture evidence:**
- The *LiteLLM Adapter Pattern* diagram shows the full chain: `Agent (ADK) → LiteLlm → LiteLLM unified interface → Anthropic API`. The model provider is isolated behind a single adapter class.
- `test_claude.py` validates the LiteLLM → Anthropic path **independently of ADK** — this decoupling means model connectivity can be debugged without involving the agent framework.
- The *Alternatives Considered* section notes that swapping to OpenAI or Gemini requires changing one string (`model="anthropic/claude-opus-4-8"` → `model="openai/gpt-4o"` etc.).

**Observed in spike:**
- LiteLLM correctly translated ADK's tool-call format to Anthropic's API format and back. No manual schema mapping was required.
- The only friction was the unstable import path for `LiteLlm` within ADK (try/except shim in `agent.py`), which is an ADK packaging issue, not a LiteLLM issue.

---

### 8. Observability Setup — Weight: 5%  →  Score: 3/5

**Rating: ⚠️ Partial**

**Architecture evidence:**
- The *Request / Data Flow* sequence shows every step in the agent loop (LLM call, tool call, tool response, final synthesis). `run_debug()` in `main.py` exposes this full event stream to stdout.
- The *Layer Responsibilities* diagram shows `run_debug()` is a property of the Orchestration Layer (ADK `InMemoryRunner`) — it is not a custom instrumentation addition.

**What works:**
- `run_debug()` provides structured event traces per invocation: model input, tool calls made, tool responses, model output. Sufficient for development-time debugging.
- `print("Tool called: <name>")` in `tools.py` provides lightweight execution confirmation at the Business Logic Layer.

**What is missing for production:**
- No structured log output (JSON lines, correlation IDs, trace IDs).
- No metrics (latency per tool call, token usage, error rates).
- No distributed tracing (OpenTelemetry integration).
- LiteLLM supports callbacks to Langfuse, Helicone, and other observability platforms — this is the natural integration point but requires explicit configuration not present in this spike.

---

### 9. Overall Portability / Lock-in Risk

**Rating: ⚠️ Medium Risk**

**Architecture evidence:**
- The *Dependency Graph* cleanly separates `tools.py` (zero ADK dependency) from `agent.py` (ADK-specific). Business logic is **fully portable** — migrating to LangGraph, OpenAI Agents SDK, or Semantic Kernel would preserve `tools.py` unchanged.
- The *LiteLLM Adapter Pattern* mitigates **model-layer lock-in** — the agent is not bound to Anthropic or any specific provider.
- Lock-in is concentrated in `agent.py`: `Agent`, `InMemoryRunner`, and `LiteLlm` are ADK-specific classes. A migration would require rewriting the agent definition and runner wiring (~40 lines), but not the business logic.

**Lock-in surface summary:**

| Layer | Lock-in to ADK? | Migration cost |
|---|---|---|
| `tools.py` (business logic) | None | Zero — copy as-is |
| `agent.py` (agent definition) | High | Rewrite ~40 lines |
| `main.py` (entry point) | Medium | Replace `InMemoryRunner` call |
| Model (LiteLLM) | None | Change one string |

---

### 10. Total Friction / Pain Points

| # | Pain Point | Severity | Evidence |
|---|---|---|---|
| 1 | Unstable `LiteLlm` import path requires try/except shim | Medium | `agent.py` lines 3–6 |
| 2 | `InMemoryRunner` is single-turn only; multi-turn requires a different runner | High | `main.py` — no session state between calls |
| 3 | Model name hardcoded in `agent.py`; not env-driven | Low | `agent.py` line 13 |
| 4 | CLI `input()` loop blocks; must be replaced for K8s/API deployment | High | `main.py` lines 15–17 |
| 5 | No native Azure or AgentCore deployment path | High | Alternatives Considered section |
| 6 | No built-in guardrails, audit logging, or governance primitives | Medium | Governance section above |
| 7 | `run_debug()` output is stdout-only; no structured/persistent observability | Medium | Observability section above |

---

### Overall Score Summary

| Criterion | Weight | Score | Weighted |
|---|---|---|---|
| Development Experience (with LiteLLM) | 15% | 10/15 | 10.0 |
| Docker / Kubernetes Deployment Ease | 20% | 10/20 | 10.0 |
| AgentCore Compatibility & Deployment | 20% | 0/20 | 0.0 |
| Azure Deployment Feasibility | 15% | 8/15 | 8.0 |
| A2A Interoperability | 10% | 5/10 | 5.0 |
| Governance / Policy Integration | 10% | 5/10 | 5.0 |
| LiteLLM Effectiveness | 5% | 5/5 | 5.0 |
| Observability Setup | 5% | 3/5 | 3.0 |
| **Total** | **100%** | | **~46/100** |

> **Primary recommendation:** Before making a final framework decision, run a dedicated AgentCore compatibility spike for Google ADK. The 20% weight on this criterion means its outcome alone can shift the score by up to 20 points.
