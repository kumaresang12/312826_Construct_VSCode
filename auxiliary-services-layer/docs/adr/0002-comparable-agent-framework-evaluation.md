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
