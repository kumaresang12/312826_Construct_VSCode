# ADR-0002: Comparable Agent Framework Evaluation Matrix for Adaptive Agents

**Status:** Accepted  
**Date:** 2026-06-30  
**Branch:** experiment/schavali-google-adk  
**Authors:** GitHub Copilot + S. Chavali

---

## Context

A comparable, simple adaptive agent was implemented in four frameworks and run through the same ASL pipeline:

1. Create
2. Build (Docker)
3. Deploy (Kubernetes)
4. Test (A2A JSON-RPC)

Frameworks evaluated:

- Google ADK
- LangGraph
- OpenAI Agents SDK
- Microsoft Semantic Kernel / Agent Framework

Local matrix execution output:

- `/tmp/asl-framework-experiments-20260630-182130/framework_matrix.md`

AgentCore and Azure deployment attempts were also captured, but are partially blocked in this environment due missing local CLIs/credentials at run time.

---

## Architecture

The comparison architecture follows a single control plane and a framework-swappable runtime plane.

Control plane (ASL):

1. `POST /adaptive-agents/create` generates an agent package from templates based on `agent_framework`.
2. `POST /adaptive-agents/build` builds a container image from the generated package.
3. `POST /adaptive-agents/deploy` deploys the image to Kubernetes in namespace `adaptive-agents`.
4. `POST /adaptive-agents/test` sends A2A JSON-RPC payloads and validates task completion.

Runtime plane (generated agent container):

1. FastAPI service exposed on container port `8000`.
2. Unified A2A envelope and task processing contract for all frameworks.
3. Framework-native execution path first, LiteLLM fallback path second.
4. Environment-driven model endpoint selection, including pod-safe host routing for local Minikube.

Shared platform components:

- Docker for image build.
- Minikube/Kubernetes for deployment and service networking.
- MinIO (S3-compatible) for build artifacts.
- Local mock OpenAI-compatible endpoint for deterministic response checks.

---

## Comparable Agents Implemented

All four variants implement the same user-level behavior and the same A2A contract; only the framework runtime changes.

1. LangGraph agent
- Baseline implementation used as default portability target.
- Most direct orchestration path with LiteLLM and lowest adaptation overhead in this repository.

2. Google ADK agent
- ADK-native agent path with LiteLLM fallback.
- Required additional adaptation around runtime API shape and execution wrappers.

3. OpenAI Agents SDK agent
- SDK-native agent path with LiteLLM fallback.
- Good developer ergonomics, with moderate framework-specific integration tuning.

4. Microsoft Semantic Kernel / Agent Framework agent
- Semantic Kernel-native invoke path with LiteLLM fallback.
- Strong enterprise and Azure alignment, but required more template/runtime shaping for parity.

---

## Decision

Adopt a multi-framework strategy in Adaptive Agents with LangGraph as default baseline, while keeping ADK, OpenAI Agents SDK, and Semantic Kernel as selectable generation targets via `agent_framework`.

- Default for broad portability now: **LangGraph**
- Recommended Azure-first secondary option: **Semantic Kernel**
- Keep ADK and OpenAI Agents SDK as supported alternatives for team/platform fit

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

## Evaluation Reasoning

The matrix is based on identical workload conditions across frameworks and observed friction during create/build/deploy/test execution.

1. Development Experience (with LiteLLM) - 15%
- LangGraph scored highest because its template and orchestration fit required the fewest framework-specific shims.
- OpenAI Agents SDK was close behind with good APIs but still needed integration-specific adaptation.
- ADK and Semantic Kernel had more wrapper and compatibility handling in this implementation.

2. Docker / Kubernetes Deployment Ease - 20%
- All frameworks benefited from a shared build/deploy pipeline.
- LangGraph remained simplest due fewer runtime adjustments.
- Semantic Kernel scored lower due additional parity tuning to match existing container/runtime expectations.

3. AgentCore Compatibility & Deployment - 20%
- This criterion is provisional because AgentCore CLI was unavailable in the environment.
- Scores represent expected integration effort from current code shape rather than full platform validation.
- LangGraph/ADK appear slightly more straightforward from current packaging assumptions, while SDK/SK need further proof.

4. Azure Deployment Feasibility - 15%
- Semantic Kernel scored highest given natural Azure ecosystem fit and expected operational alignment.
- OpenAI Agents SDK was moderate-high due cloud-friendly patterns.
- LangGraph moderate, ADK lower in an Azure-first context.
- This row is also provisional because Azure CLI/auth were unavailable.

5. A2A Interoperability - 10%
- All four frameworks passed A2A test flow after network endpoint normalization.
- LangGraph scored slightly higher due cleaner parity path and fewer late-stage adjustments.

6. Governance / Policy Integration - 10%
- Semantic Kernel scored highest due stronger enterprise control-plane alignment in Microsoft-centric environments.
- LangGraph scored well due flexibility and lower lock-in, but with less out-of-box enterprise governance coupling.

7. LiteLLM Effectiveness - 5%
- LangGraph scored highest because LiteLLM integration was most direct and stable in template execution.
- Other frameworks were effective, but required extra compatibility logic.

8. Observability Setup - 5%
- Scores are close because current observability is mostly platform-level logs/probes rather than framework-native tracing.
- No framework received a top score because a standardized tracing baseline is still pending.

9. Overall Portability / Lock-in Risk
- LangGraph is lowest lock-in for this implementation due general-purpose orchestration and provider-agnostic fit.
- ADK, SDK, and SK each introduce moderate ecosystem gravity tied to their native platforms.

10. Total Friction / Pain Points
- Shared ASL pipeline reduced infra variance substantially.
- Remaining friction was mostly framework runtime adaptation, endpoint routing in local cluster tests, and platform prerequisite gaps.

How to read weighted totals:

- Weighted score is computed as: `sum(score x weight)` using the eight weighted criteria above.
- Unweighted rows (portability, friction) are qualitative decision support and intentionally excluded from the numeric total.

---

## Notes on Confidence

Confidence is **high** for local create/build/deploy/A2A interoperability findings, and **medium** for AgentCore/Azure rows due environment constraints:

- AgentCore CLI unavailable during attempts
- Azure CLI/auth unavailable during attempts

Related attempt logs:

- `/tmp/asl-framework-experiments-manual-20260630-174330/agentcore_attempt.md`
- `/tmp/asl-framework-experiments-manual-20260630-174330/azure_attempt.md`

---

## Consequences

Positive:

- Teams can select framework by use case without changing infrastructure pipeline.
- Comparable experimentation is repeatable via a single script.
- A2A contract parity is preserved across frameworks.

Trade-offs:

- Template maintenance burden increases with each supported framework.
- Cross-cloud conclusions (AgentCore/Azure) remain partially provisional until environment prerequisites are met.

---

## Follow-up Actions

1. Re-run AgentCore compatibility row once AgentCore CLI and target account access are available.
2. Re-run Azure feasibility row once `az` auth and target subscription are configured.
3. Add standard tracing/metrics adapter so observability scores are based on a common instrumentation baseline.
4. Revisit weighted scores after cloud runs to confirm or adjust framework ranking.
