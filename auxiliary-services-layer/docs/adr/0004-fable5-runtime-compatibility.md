# ADR-0004: Fable 5 Runtime Compatibility for Adaptive Agents

- Status: Accepted
- Date: 2026-07-05
- Owners: ASL / Adaptive Agents

## Context

A deployed adaptive agent (ADK runtime) was reachable and healthy, but runtime prompt execution failed with:

- `a2a.utils.errors.InternalError`
- `litellm.exceptions.UnsupportedParamsError`
- Message: `claude-fable-5 does not support temperature=0. Only temperature=1 is supported.`

The generated runtime sends `temperature=agent_config.MODEL_TEMPERATURE` and the default template/model configuration uses `MODEL_TEMPERATURE=0`.

In the same environment, service/pod/deployment health checks, port-forwarding, and A2A JSON-RPC transport were successful, so the issue was isolated to provider parameter compatibility at inference time.

## Decision

For Fable 5 deployments, set the deployment environment variable:

- `LITELLM_DROP_PARAMS=true`

and keep model configuration explicit:

- `LLM_MODEL=anthropic/claude-fable-5`

This allows LiteLLM to drop unsupported parameters instead of failing the call.

## Implementation

Operational command sequence used:

```bash
kubectl set env deployment/adk-supply-chain-agent-01-deployment \
  -n adaptive-agents \
  LLM_MODEL=anthropic/claude-fable-5 \
  LITELLM_DROP_PARAMS=true

kubectl rollout restart deployment/adk-supply-chain-agent-01-deployment -n adaptive-agents
kubectl rollout status deployment/adk-supply-chain-agent-01-deployment -n adaptive-agents
```

Validation command:

```bash
./auxiliary-services-layer/scripts/test_agent_run.sh "Give 3 actions to reduce delayed shipments."
```

Successful result:

- HTTP `200`
- Non-error business response text from Fable 5
- No `UnsupportedParamsError` in logs

## Consequences

### Positive

- Fable 5 model can be used without code regeneration or template modifications.
- Existing test harness remains valid.
- Runtime failures due to unsupported params are mitigated for compatible providers.

### Trade-offs

- Unsupported params are silently dropped when `LITELLM_DROP_PARAMS=true`.
- Fine-grained sampling controls may not apply consistently across providers.

## Follow-up

1. Persist `LITELLM_DROP_PARAMS=true` in deployment defaults for Fable 5 profiles.
2. Add explicit compatibility notes in local setup docs for provider/model-specific parameter constraints.
3. Optionally evolve generated templates to set provider-appropriate defaults (for example, Anthropic-compatible temperature behavior).

---

## Goal #1 Evaluation Matrix (Google ADK Only)

This matrix is intentionally scoped to Google ADK runtime behavior in this ADR.
Other frameworks are marked as `N/E` (not evaluated in this decision record).

| Evaluation Criteria | Google ADK | LangGraph | OpenAI Agents SDK | Microsoft Semantic Kernel / Agent Framework | Notes / Observations |
|---|---|---|---|---|---|
| Development Experience (with LiteLLM) | Supported with customization | N/E | N/E | N/E | Required setting `LITELLM_DROP_PARAMS=true` for Fable 5 due to unsupported `temperature=0`. |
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
1. Set `LLM_MODEL=anthropic/claude-fable-5`.
2. Run test prompt and capture failure.
3. Enable `LITELLM_DROP_PARAMS=true`.
4. Re-run test prompt and confirm success.

**Pass criteria:**
- Failure before compatibility flag includes `UnsupportedParamsError` for temperature.
- Success after flag returns valid business response text.

### 2) Docker / Kubernetes Deployment Ease

**Objective:** Verify create/build/deploy artifacts run reliably in Kubernetes.

**Experiment:**
1. Trigger deployment rollout.
2. Verify pod readiness and service endpoint.
3. Execute health checks before and after runtime env changes.

**Pass criteria:**
- Deployment rollout completes successfully.
- Pod remains `Running` and `/health` returns HTTP `200`.

### 3) A2A Compliance

**Objective:** Confirm generated ADK runtime maintains A2A JSON-RPC compatibility.

**Experiment:**
1. Send `SendMessage` JSON-RPC request via the test script.
2. Validate response shape includes expected A2A result envelope.

**Pass criteria:**
- HTTP response is `200`.
- Response contains valid A2A task/message structure.

### 4) LiteLLM Effectiveness

**Objective:** Validate LiteLLM model routing and provider integration.

**Experiment:**
1. Set model alias to Fable 5.
2. Verify LiteLLM logs report Anthropic provider and selected model alias.
3. Confirm business response output after compatibility override.

**Pass criteria:**
- Logs show `LiteLLM completion() model=claude-fable-5; provider=anthropic`.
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
