---
status: "accepted"
date: 2026-07-02
decision-makers: Nitin Joseph
---

# AgentCore Runtime Compatibility for A2A Agents

## Context and Problem Statement

The evaluation matrix requires assessing whether Semantic Kernel agents built on this platform can be deployed to Amazon Bedrock AgentCore Runtime without rewriting agent business logic. The initial assumption was that AgentCore uses a proprietary invocation protocol incompatible with A2A, requiring a separate adapter layer. This ADR documents what the actual compatibility requirements are, based on the AgentCore documentation.

## Decision Drivers

* Agent business logic (`app/agent.py`, `app/tools.py`) must not change between deployment targets.
* The deployment path to AgentCore must be achievable by SRE without FDE involvement.
* Changes to the agent template must not break the existing Kubernetes/Minikube deployment path.

## Decision Outcome

**No protocol adapter is needed.** Amazon Bedrock AgentCore Runtime natively supports the A2A protocol (JSON-RPC 2.0 over HTTP) as a first-class deployment target. Our agents already implement this protocol. The delta from the current Kubernetes template to AgentCore compatibility is three small changes:

1. Add `GET /ping` endpoint to `__main__.py.tmpl` — AgentCore requires this for session lifecycle management.
2. Build images with `--platform linux/arm64` — AgentCore Runtime requires ARM64 containers.
3. Deploy service injects `PORT=9000` as an environment variable when creating an AgentCore Runtime — A2A mode requires the container to listen on port 9000.

### Consequences

* Good, because zero changes to `app/agent.py`, `app/tools.py`, or `app/agent_executor.py` are required. The FDE writes their agent once.
* Good, because the ARM64 build flag also benefits Apple Silicon dev machines (native execution).
* Good, because the `/ping` endpoint is a harmless addition that works on Kubernetes too — it returns `{"status": "Healthy"}` without side effects.
* Bad, because ARM64 images cannot run on amd64-only CI runners without QEMU emulation. Build times will increase if QEMU is needed.
* Neutral, because port 9000 is an AgentCore-specific constraint handled entirely at deploy time — no agent template changes needed.

### Confirmation

The implementation is correct if:
1. `GET /ping` on the running agent returns HTTP 200 `{"status": "Healthy"}`.
2. `docker inspect <image> | jq '.[].Architecture'` returns `arm64`.
3. The existing Minikube deployment and test suite continue to pass unchanged.

## What AgentCore A2A Mode Requires (from AWS docs)

| Requirement | Our current state | Change needed |
|---|---|---|
| Transport: JSON-RPC 2.0 over HTTP | ✅ A2A SDK provides this | None |
| `POST /` — JSON-RPC endpoint | ✅ `create_jsonrpc_routes` mounts at `/` | None |
| `GET /.well-known/agent-card.json` | ✅ `create_agent_card_routes` provides this | None |
| `GET /ping` returning `{"status": "Healthy"}` | ❌ Missing | Added to `__main__.py.tmpl` |
| Container on port 9000 | ❌ Default varies by agent config | Deploy service sets `PORT=9000` for AgentCore |
| ARM64 container image | ❌ Build was platform-agnostic | `--platform linux/arm64` added to build command |
| ARM64 container image | ❌ Build was platform-agnostic | `--platform linux/arm64` added to build command |

## What This Does NOT Cover

* **AgentCore HTTP protocol mode** (`POST /invocations`) — this is a different AgentCore option where the container receives `{"prompt": "..."}` at `/invocations`. Not relevant to our A2A agents.
* **AgentCore MCP protocol mode** — out of scope.
* **Vertex AI, Azure Container Apps** — separate ADR when those targets are in scope.

## Infrastructure Prerequisites (not code — SRE/admin required)

| Action | Who | Notes |
|---|---|---|
| Enable Bedrock AgentCore in the AWS account/region | Account admin | One-time service opt-in |
| Create IAM execution role for AgentCore | Admin/SRE | Needs `bedrock-agentcore.amazonaws.com` trust + execution policy |
| ECR repository creation | SRE | `ecr:CreateRepository` per agent |
| LiteLLM endpoint reachability from AgentCore | SRE | AgentCore containers run in AWS-managed infra; they need a publicly reachable LiteLLM endpoint (e.g., dev01 ALB) or VPC injection |
| Deploy service: `deploy_mode: agentcore` code path | Platform team | Calls `CreateAgentRuntime` with ECR image URI, execution role ARN, `PORT=9000`, A2A protocol config |

## More Information

* AWS AgentCore A2A protocol contract: https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/runtime-a2a-protocol-contract.html
* Prerequisite ADR: `0002-semantic-kernel-agent-framework.md`
