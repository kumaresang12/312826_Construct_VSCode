# Adaptive Agents Framework Comparison (High-Signal Set)

This runbook executes a comparable experiment set for:
- langgraph (existing baseline)
- adk (Google ADK)
- openai_agents (OpenAI Agents SDK)
- semantic_kernel (Microsoft Semantic Kernel / Agent Framework path)

All three go through the same ASL pipeline:
1. Create agent source from template
2. Build Docker image via build-service
3. Deploy to Kubernetes via deploy-service
4. Probe with A2A JSON-RPC

## Prerequisites

- Local stack running (ASL/build/deploy/mock):
  - scripts/start_local_adaptive_stack.sh
- Command dependencies:
  - curl
  - jq

## Execute Full Matrix

Run:

```bash
scripts/run_adaptive_framework_experiments.sh
```

Optional env overrides:
- ASL_URL (default: http://localhost:8001)
- OUT_DIR (default: /tmp/asl-framework-experiments-<timestamp>)
- TEST_MESSAGE (default short interoperability probe)
- LLM_API_BASE_FOR_PODS (default: http://host.minikube.internal:4010/v1)

Outputs:
- one folder per framework with create/build/deploy/test payloads
- framework_matrix.md summary table

## Latest Run (Validated)

- Output folder: /tmp/asl-framework-experiments-20260630-181327
- Result: create/build/deploy/test succeeded for all frameworks.
- Notes:
  - Deploy returns cluster-internal service URLs; runner establishes host-side
    kubectl port-forwards for testing.
  - Runtime LLM endpoint for pods must be reachable from Minikube. Use
    host.minikube.internal, not localhost.

## AgentCore and Azure Attempts

Run:

```bash
scripts/attempt_agentcore_azure.sh
```

Outputs:
- agentcore_attempt.md
- azure_attempt.md

These logs intentionally capture friction/failure points when CLIs or credentials are unavailable.

## A2A Interoperability Scope for This Phase

This phase validates protocol-level interoperability parity:
- every framework agent serves the same A2A interface contract
- each is reachable through direct A2A JSON-RPC calls

Not yet included:
- true cross-agent delegation/collaboration graphs (agent-to-agent handoff tools)
- Microsoft Semantic Kernel / Agent Framework parity implementation

Those can be added in the next phase after this baseline matrix is stable.
