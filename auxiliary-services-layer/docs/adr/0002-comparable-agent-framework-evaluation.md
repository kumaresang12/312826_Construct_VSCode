# ADR-0002: Cross-Framework Comparable Adaptive Agents (LangGraph, ADK, OpenAI Agents SDK, Semantic Kernel)

**Status:** Accepted  
**Date:** 2026-06-30  
**Branch:** `feat/RIAI-7963-comparable-agent-frameworks`  
**Authors:** S. Chavali, GitHub Copilot

---

## Context

The adaptive agents service in ASL previously centered on a single generated runtime path. To compare framework fit for enterprise deployment choices, we needed a like-for-like implementation of the same simple adaptive agent across four frameworks:

- LangGraph
- Google ADK
- OpenAI Agents SDK
- Microsoft Semantic Kernel / Agent Framework

The requirement was not just code generation parity, but end-to-end operational parity through the same lifecycle:

1. Create
2. Build
3. Deploy
4. Test (A2A JSON-RPC)

This comparison also needed to reuse the existing LiteLLM approach wherever possible so model-routing differences do not invalidate framework-level conclusions.

In addition, there was an explicit request to assess interoperability and platform feasibility (A2A, AgentCore, Azure), and to capture friction points as part of architecture decision documentation.

---

## Decision

Introduce and keep a multi-framework generation model in adaptive agents, with `agent_framework` selecting one of the four framework template sets while preserving a shared A2A contract and shared ASL control-plane workflow.

- Keep **LangGraph** as the default baseline for broad portability.
- Keep **Google ADK**, **OpenAI Agents SDK**, and **Semantic Kernel** as first-class alternatives.
- Use framework-native execution first and LiteLLM fallback where needed to keep behavior comparable.

### How It Works

The architecture separates a shared control plane from framework-swappable runtime implementations.

Control plane (unchanged workflow):

```
POST /adaptive-agents/create
	-> generate tarball from framework templates
POST /adaptive-agents/build
	-> container image build
POST /adaptive-agents/deploy
	-> Kubernetes deployment/service
POST /adaptive-agents/test
	-> A2A JSON-RPC validation
```

Runtime plane (framework-specific generated code):

- FastAPI + A2A serving contract remains consistent.
- Framework runtime differs by selected template directory.
- Each runtime attempts framework-native execution first.
- LiteLLM integration is reused as fallback/compatibility path.

Shared infra used during validation:

- Docker
- Minikube + Kubernetes
- MinIO (S3-compatible artifacts)
- Local mock OpenAI-compatible endpoint for deterministic checks

### Architecture Diagram

```mermaid
flowchart TD
	U[User or Automation Script] --> C[ASL API Create]
	C --> B{agent_framework}

	B --> LG[LangGraph Templates]
	B --> ADK[ADK Templates]
	B --> OAI[OpenAI Agents Templates]
	B --> SK[Semantic Kernel Templates]

	LG --> PKG[Generated Agent Package]
	ADK --> PKG
	OAI --> PKG
	SK --> PKG

	PKG --> S3[Artifact Storage MinIO or S3]
	S3 --> BUILD[ASL Build Service]
	BUILD --> IMG[Docker Image]
	IMG --> DEPLOY[ASL Deploy Service]
	DEPLOY --> K8S[Kubernetes Deployment and Service]

	K8S --> AGENT[Generated Agent Runtime FastAPI plus A2A]
	AGENT --> NATIVE[Framework Native Execution]
	AGENT --> LLMFB[LiteLLM Fallback Path]

	NATIVE --> RESP[A2A Response]
	LLMFB --> RESP

	TEST[ASL Test Service A2A JSON-RPC] --> AGENT
	RESP --> TEST
```

---

## Technical Implementation Walkthrough

This section describes the concrete implementation path from API input to validated runtime behavior.

### 1. Framework selection enters through request contracts

- `CreateAgentRequest` and `CreateFromAgentCardRequest` include `agent_framework`.
- Accepted values include `langgraph`, `adk`, `openai_agents`, and `semantic_kernel`.

### 2. API layer forwards framework choice to generator

- Create endpoints pass `agent_framework` to the builder without changing endpoint shape.
- This keeps existing clients compatible while allowing framework-specific generation.

### 3. Builder resolves template root and dependency set

- Builder maps `agent_framework` to template directories:
	- `templates/`
	- `templates-adk/`
	- `templates-openai-agents/`
	- `templates-semantic-kernel/`
- Builder also selects framework-appropriate dependency defaults.

### 4. Builder renders framework-specific runtime code

- Framework-specific `agent.py`, `agent_executor.py`, and entry wiring are rendered.
- Tool generation logic adapts to framework expectations (decorated tool forms vs plain callables).
- Shared runtime configuration files remain aligned across frameworks where possible.

### 5. Environment and runtime secrets are generated consistently

- `.env` and `.env.example` generation includes common and framework-relevant fields.
- Google-specific runtime values are passed through for ADK/Gemini-oriented runs.
- Runtime model endpoints are environment-driven for local and cluster execution parity.

### 6. Artifact packaging and build

- Generated content is packaged and stored for build-service consumption.
- Build step creates framework-specific container images from generated sources.
- Local experiments include image-load handling for Minikube runtime availability.

### 7. Deployment and service exposure

- Deploy service applies Kubernetes deployment/service resources.
- Generated agent containers listen on expected service port (`8000`) for ASL compatibility.
- For host-side local testing, `kubectl port-forward` is used where cluster service URLs are not host-routable.

### 8. A2A test execution and interoperability validation

- ASL test endpoint sends standardized A2A JSON-RPC requests to deployed agents.
- Validation confirms task completion and response payload shape consistency.
- All four frameworks passed this flow in the final matrix run.

### 9. Experiment automation implementation

- A single script executes create/build/deploy/test for each framework and writes matrix artifacts.
- The script includes deployment readiness checks and local networking adjustments needed for reproducible runs.
- A companion script records AgentCore/Azure attempt status and friction points.

### 10. Operational constraints captured in implementation

- Pod-to-host model endpoint routing was normalized for local Minikube environments.
- AgentCore and Azure execution were partially blocked by unavailable local CLI/auth prerequisites.
- These constraints were documented and reflected in confidence notes and scoring assumptions.

---

## Comparable Agents Implemented

All variants implement equivalent behavior and A2A interface; only runtime framework changes.

1. **LangGraph agent**
- Baseline path.
- Lowest adaptation overhead in this repository.

2. **Google ADK agent**
- ADK-native runtime path.
- LiteLLM fallback retained for non-native routing parity.
- Required additional wrapper-level compatibility handling.

3. **OpenAI Agents SDK agent**
- SDK-native runtime path.
- LiteLLM fallback integrated for parity.
- Moderate adaptation effort.

4. **Microsoft Semantic Kernel / Agent Framework agent**
- SK-native invoke path.
- LiteLLM fallback retained.
- Strong Azure-oriented fit but required additional parity tuning.

---

## Evaluation Matrix

Scoring scale: `1` (poor/high friction) to `5` (strong/low friction).

| Evaluation Criteria | Weight (Optional) | Google ADK | LangGraph | OpenAI Agents SDK | Microsoft Semantic Kernel / Agent Framework | Notes / Observations |
|---|---:|---:|---:|---:|---:|---|
| Development Experience (with LiteLLM) | 15% | 3.5 | 4.5 | 4.0 | 3.5 | LangGraph had least adaptation friction in this codebase. ADK/SK needed fallback handling due API shape differences. |
| Docker / Kubernetes Deployment Ease | 20% | 4.0 | 4.5 | 4.0 | 3.5 | All four deploy through same build/deploy services. SK required extra template tuning to keep parity. |
| AgentCore Compatibility & Deployment | 20% | 3.0 | 3.5 | 2.5 | 2.5 | Environment lacked AgentCore CLI, so this row is evidence-limited. Scores reflect expected effort from current integration shape. |
| Azure Deployment Feasibility | 15% | 2.5 | 3.0 | 3.5 | 4.5 | SK has strongest natural Azure alignment. ADK is less Azure-native. Azure CLI/auth was unavailable in this run. |
| A2A Interoperability | 10% | 4.0 | 4.5 | 4.0 | 4.0 | All frameworks returned successful A2A task completion after endpoint routing fixes. |
| Governance / Policy Integration | 10% | 3.5 | 4.0 | 3.5 | 4.5 | SK generally aligns best with Microsoft enterprise governance controls. |
| LiteLLM Effectiveness | 5% | 4.0 | 5.0 | 4.5 | 4.0 | LangGraph path had most direct and stable LiteLLM integration in current templates. |
| Observability Setup | 5% | 3.5 | 4.0 | 4.0 | 4.0 | All rely mainly on container/log probes now; no framework-specific tracing stack fully standardized yet. |
| Overall Portability / Lock-in Risk | - | Medium | Low | Medium | Medium | LangGraph remains most provider-agnostic in this implementation. SK/ADK are stronger around ecosystem-specific features. |
| Total Friction / Pain Points | - | Medium | Low | Medium | Medium | Shared pipeline reduced infra variance; framework runtime differences still introduce moderate implementation friction. |

### Overall Score (Weighted)

| Framework | Weighted Score (100%) |
|---|---:|
| Google ADK | 68.5 |
| LangGraph | 80.5 |
| OpenAI Agents SDK | 72.0 |
| Microsoft Semantic Kernel / Agent Framework | 73.0 |

---

## Experiment Evidence by Metric

This section enumerates the exact experiments used per matrix row and whether the score was directly tested or inferred.

| Metric Row | Experiments Executed | Artifacts | Evidence Type |
|---|---|---|---|
| Development Experience (with LiteLLM) | Implemented all 4 framework templates, resolved runtime parity issues, and completed final matrix run for each framework. | `scripts/run_adaptive_framework_experiments.sh`; per-framework create/build/deploy/test artifacts under `/tmp/asl-framework-experiments-20260630-182130/` | Empirical + engineering judgment |
| Docker / Kubernetes Deployment Ease | For each framework: create -> build -> minikube image load -> deploy -> health probe via port-forward. | `/tmp/asl-framework-experiments-20260630-182130/<framework>/{build.json,deploy.json,summary.json}` | Directly tested |
| AgentCore Compatibility & Deployment | Ran AgentCore prerequisite check script; verified CLI availability. | `scripts/attempt_agentcore_azure.sh`; `/tmp/asl-framework-experiments-manual-20260630-174330/agentcore_attempt.md` | Blocked prerequisite; provisional score |
| Azure Deployment Feasibility | Ran Azure prerequisite check script; verified `az` availability/auth context. | `scripts/attempt_agentcore_azure.sh`; `/tmp/asl-framework-experiments-manual-20260630-174330/azure_attempt.md` | Blocked prerequisite; provisional score |
| A2A Interoperability | For each framework: ASL test endpoint call and direct A2A JSON-RPC `SendMessage` probe. | `/tmp/asl-framework-experiments-20260630-182130/<framework>/{test_via_asl.json,test_direct_a2a.json}` | Directly tested |
| Governance / Policy Integration | No dedicated governance runtime benchmark executed; scored from framework ecosystem fit and enterprise control alignment assessment. | ADR reasoning and implementation review | Inferred |
| LiteLLM Effectiveness | Executed framework runs using LiteLLM-compatible runtime settings and validated successful response completion. | `/tmp/asl-framework-experiments-20260630-182130/framework_matrix.md` and per-framework test artifacts | Directly tested for compatibility; rank partly inferred |
| Observability Setup | No dedicated tracing/metrics benchmark executed; assessed from available container logs/probes and debugging workflow. | Matrix run logs and operational notes | Inferred |
| Overall Portability / Lock-in Risk | No standalone benchmark; assessed from dependency/runtime coupling across frameworks. | Template/dependency implementation review | Inferred |
| Total Friction / Pain Points | Aggregated from repeated matrix runs and resolved failures (networking, image handling, readiness, endpoint routing). | Multiple `/tmp/asl-framework-experiments-*` runs and final stable run | Empirical + engineering judgment |

### Final Evidence Classification

- Directly tested rows: Docker/Kubernetes Ease, A2A Interoperability, LiteLLM compatibility behavior.
- Prerequisite-blocked rows: AgentCore Compatibility, Azure Deployment Feasibility.
- Inferred rows: Governance, Observability, Portability/Lock-in.
- Hybrid rows (empirical + judgment): Development Experience, Total Friction.

---

## Evaluation Reasoning

The matrix is based on identical workflow conditions and observed friction while executing create/build/deploy/test across all frameworks.

### 1) Development Experience (with LiteLLM) - 15%

- **LangGraph (4.5):** least amount of additional framework shims in this repository.
- **OpenAI Agents SDK (4.0):** strong API ergonomics with moderate adaptation overhead.
- **ADK (3.5) and SK (3.5):** more compatibility glue to preserve parity with existing generation/runtime assumptions.

### 2) Docker / Kubernetes Deployment Ease - 20%

- Shared pipeline helped all frameworks.
- LangGraph remained simplest operationally.
- SK required more parity-specific adjustments for runtime alignment.

### 3) AgentCore Compatibility & Deployment - 20%

- Provisional scoring: AgentCore CLI was unavailable in the test environment.
- Scores represent expected effort based on current package/runtime shape, not full platform execution proof.

### 4) Azure Deployment Feasibility - 15%

- SK scores highest due natural Azure alignment.
- OpenAI Agents SDK is moderate-high for cloud deployment patterns.
- ADK lower in Azure-first contexts.
- Provisional row due unavailable Azure CLI/auth at run time.

### 5) A2A Interoperability - 10%

- All four frameworks passed A2A flow after endpoint normalization.
- LangGraph slightly higher due smoother parity path.

### 6) Governance / Policy Integration - 10%

- SK strongest in Microsoft enterprise governance alignment.
- LangGraph strong flexibility, but fewer built-in enterprise coupling assumptions.

### 7) LiteLLM Effectiveness - 5%

- LangGraph highest due most direct and stable integration path in current templates.
- Other frameworks remain effective with additional compatibility handling.

### 8) Observability Setup - 5%

- Close scores because current observability is mostly platform/container level.
- No top score because standardized framework-level tracing has not yet been introduced.

### 9) Overall Portability / Lock-in Risk

- LangGraph lowest lock-in in this implementation.
- ADK, OpenAI Agents SDK, and SK each carry moderate ecosystem gravity.

### 10) Total Friction / Pain Points

- Biggest friction was framework-specific runtime adaptation and environment prerequisites for external platforms.
- Shared ASL flow significantly reduced infrastructure variance across frameworks.

Weighted total calculation:

- Weighted score = `sum(score * weight)` across the eight weighted criteria.
- Unweighted rows (portability and friction) are qualitative and intentionally excluded from numeric totals.

---

## Alternatives Considered

### 1. Keep only one framework (LangGraph-only)

Rejected because it prevents comparative architecture decisions and blocks teams preferring ADK/SK/SDK-native workflows.

### 2. Build separate APIs per framework

Rejected because it increases surface area and duplicates control-plane logic. The `agent_framework` selector is simpler and preserves compatibility.

### 3. Compare frameworks outside ASL pipeline

Rejected because conclusions would not represent real operational behavior in this system (build/deploy/test and A2A integration are core evaluation factors).

---

## Consequences

### Positive

- Enables practical framework choice without changing build/deploy/test control-plane behavior.
- Preserves a common A2A contract while allowing runtime diversity.
- Makes framework trade-offs explicit through repeatable matrix-based evaluation.

### Negative / Trade-offs

- More template directories and runtime variants to maintain.
- Higher regression risk when shared assumptions evolve.
- AgentCore/Azure conclusions remain partial until prerequisites are available and reruns complete.

---

## Notes on Confidence

Confidence is **high** for local create/build/deploy/A2A findings, and **medium** for AgentCore/Azure criteria due environment constraints.

- AgentCore CLI unavailable during attempts
- Azure CLI/auth unavailable during attempts

Related attempt artifacts:

- `/tmp/asl-framework-experiments-manual-20260630-174330/agentcore_attempt.md`
- `/tmp/asl-framework-experiments-manual-20260630-174330/azure_attempt.md`

---

## Files Changed (Primary)

| File | Change |
|---|---|
| `src/services/adaptive_agents/models.py` | Added `agent_framework` support for create requests |
| `src/app/api/v1/adaptive_agents.py` | Forwarded `agent_framework` in create paths |
| `src/services/adaptive_agents/builder.py` | Framework-based template/dependency/tool rendering logic |
| `src/services/adaptive_agents/templates-adk/` | Added ADK template set |
| `src/services/adaptive_agents/templates-openai-agents/` | Added OpenAI Agents SDK template set |
| `src/services/adaptive_agents/templates-semantic-kernel/` | Added Semantic Kernel template set |
| `src/services/adaptive_agents/templates/docker-compose.yml.tmpl` | Added Google env passthrough values |
| `scripts/run_adaptive_framework_experiments.sh` | Added matrix execution automation |
| `scripts/attempt_agentcore_azure.sh` | Added AgentCore/Azure attempt script |
| `docs/adaptive-agent-framework-experiments.md` | Added experiment runbook and execution notes |

---

## Validation Summary

Latest local matrix run completed successful create/build/deploy/test and A2A response across all four frameworks.

Artifact:

- `/tmp/asl-framework-experiments-20260630-182130/framework_matrix.md`

---

## Follow-up Actions

1. Re-run AgentCore compatibility once AgentCore CLI and access are available.
2. Re-run Azure feasibility once `az` auth and target subscription are configured.
3. Introduce a standard tracing/metrics adapter so observability comparison uses a common baseline.
4. Recompute weighted ranking after cloud reruns and update this ADR if scores materially change.
