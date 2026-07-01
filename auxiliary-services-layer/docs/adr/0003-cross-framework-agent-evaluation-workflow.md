# ADR-0003: Standard Workflow for Cross-Framework Agent Evaluation

**Status:** Accepted  
**Date:** 2026-07-01  
**Branch:** `feat/RIAI-7963-comparable-agent-frameworks`  
**Authors:** S. Chavali, GitHub Copilot

---

## Context

Cross-framework comparisons (Google ADK, LangGraph, OpenAI Agents SDK, Semantic Kernel, and future SDKs) need a single, repeatable workflow that can be shared across engineering, platform, and architecture reviewers.

Previous documentation captured implementation details and scoring outputs, but a clean process diagram is needed for wider stakeholder communication and consistent execution.

---

## Decision

Adopt the workflow below as the standard process for framework comparison runs and documentation.

- Use one common path from framework selection to final findings.
- Keep test inputs consistent across frameworks.
- Require evidence capture before matrix updates.
- Use this diagram in ADRs, PR descriptions, and review decks.

---

## Standard Evaluation Workflow Diagram

```mermaid
flowchart TB
    %% ---------- Styles ----------
    classDef startEnd fill:#0B3D91,color:#fff,stroke:#0B3D91,stroke-width:2px;
    classDef phase fill:#F5F9FF,color:#0B1F3A,stroke:#5B8DEF,stroke-width:1.5px;
    classDef deliverable fill:#E8FFF1,color:#0A4B2A,stroke:#2EAD67,stroke-width:1.5px;
    classDef decision fill:#FFF8E6,color:#6B4E00,stroke:#E0A100,stroke-width:1.5px;
    classDef evidence fill:#F3F0FF,color:#3B2E7E,stroke:#7E6DFF,stroke-width:1.5px;

    S([START]):::startEnd --> F[Select Framework or SDK<br/>Google ADK, LangGraph, OpenAI SDK,<br/>Semantic Kernel, Anthropic SDK, etc.]:::phase

    F --> P1
    subgraph P1[Phase 1: Build Comparable Agent]
      direction TB
      C1[Use same business use case and prompt]:::phase
      C2[Configure LiteLLM + target LLM]:::phase
      C3[Implement agent in selected SDK]:::phase
      D1([Deliverable: Working agent source code]):::deliverable
      C1 --> C2 --> C3 --> D1
    end

    P1 --> G1{Creation successful?}:::decision
    G1 -- No --> R1[Fix SDK integration or prompt/tool config]:::phase --> P1
    G1 -- Yes --> P2

    subgraph P2[Phase 2: Package and Deploy]
      direction TB
      B1[Package runtime + dependencies]:::phase
      B2[Build Docker image + artifacts]:::phase
      B3[Deploy to Minikube or K3s]:::phase
      B4[Verify startup, health, networking]:::phase
      D2([Deliverable: Running agent endpoint]):::deliverable
      B1 --> B2 --> B3 --> B4 --> D2
    end

    P2 --> G2{Deployment healthy?}:::decision
    G2 -- No --> R2[Fix image, ports, readiness, service routing]:::phase --> P2
    G2 -- Yes --> P3

    subgraph P3[Phase 3: Interoperability and Registration]
      direction TB
      A1[Generate Agent Card]:::phase
      A2[Expose A2A endpoint]:::phase
      A3[Validate protocol compliance]:::phase
      A4[Register in Agent Registry<br/>metadata + endpoint + discovery check]:::phase
      D3([Deliverable: A2A-compliant registered agent]):::deliverable
      A1 --> A2 --> A3 --> A4 --> D3
    end

    P3 --> G3{Invocation successful?}:::decision
    G3 -- No --> R3[Fix protocol mapping, registry data, client contract]:::phase --> P3
    G3 -- Yes --> P4

    subgraph P4[Phase 4: Evaluation and Documentation]
      direction TB
      V1[Run common invocation script<br/>same client + same input prompt]:::phase
      V2[Capture metrics:<br/>creation effort, LiteLLM and LLM compatibility,<br/>Docker/K8s compatibility, portability,<br/>A2A compliance, lock-in, pain points]:::phase
      V3[Update matrix status:<br/>Supported / Customization / Not Supported]:::phase
      V4[Attach evidence:<br/>commands, logs, screenshots, issues]:::evidence
      V5[Document findings:<br/>constraints, limitations, advantages,<br/>recommendations, best use cases]:::phase
      D4([Deliverable: Final evaluation report]):::deliverable
      V1 --> V2 --> V3 --> V4 --> V5 --> D4
    end

    D4 --> E([END]):::startEnd
```

---

## Consequences

### Positive

- A common comparison flow improves repeatability and review quality.
- Stakeholders can quickly see decision gates, evidence expectations, and deliverables.
- Future framework additions can follow the same process with minimal documentation churn.

### Trade-offs

- Adds process discipline overhead for quick spikes.
- Requires consistent artifact capture to keep matrix updates auditable.

---

## Usage Guidance

Use this ADR when:

1. Running new framework comparisons.
2. Creating architecture review artifacts.
3. Explaining evaluation methodology in PRs or governance reviews.

Reference companion ADR for implementation and scoring details:

- `docs/adr/0002-comparable-agent-framework-evaluation.md`
