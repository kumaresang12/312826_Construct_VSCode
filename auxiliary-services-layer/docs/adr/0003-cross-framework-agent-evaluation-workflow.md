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
flowchart TD
    A([START]) --> B[Select Agent SDK or Framework<br/>Google ADK, LangGraph, OpenAI SDK,<br/>Semantic Kernel, Anthropic SDK, etc.]

    B --> C
    subgraph C[1. CREATE AGENT]
      C1[Use same business use case and prompt]
      C2[Configure LiteLLM]
      C3[Connect to chosen LLM]
      C4[Build agent using selected SDK]
      C5([Deliverable: Working agent source code])
      C1 --> C2 --> C3 --> C4 --> C5
    end

    C --> D
    subgraph D[2. BUILD AGENT]
      D1[Package application]
      D2[Generate Docker image]
      D3[Build runtime artifacts]
      D4[Verify build success]
      D5([Deliverable: Docker image])
      D1 --> D2 --> D3 --> D4 --> D5
    end

    D --> E
    subgraph E[3. DEPLOY AGENT]
      E1[Deploy on Minikube or K3s]
      E2[Verify container startup]
      E3[Verify health endpoint]
      E4[Verify networking]
      E5([Deliverable: Running agent endpoint])
      E1 --> E2 --> E3 --> E4 --> E5
    end

    E --> F
    subgraph F[4. EXPOSE AS A2A SERVICE]
      F1[Generate Agent Card]
      F2[Publish A2A endpoint]
      F3[Verify A2A protocol support]
      F4([Deliverable: A2A-compliant agent])
      F1 --> F2 --> F3 --> F4
    end

    F --> G
    subgraph G[5. REGISTER AGENT]
      G1[Register in Agent Registry]
      G2[Store metadata and endpoint]
      G3[Validate discovery]
      G4([Deliverable: Registered agent])
      G1 --> G2 --> G3 --> G4
    end

    G --> H
    subgraph H[6. INVOKE AGENT]
      H1[Run common test script]
      H2[Use same input prompt and client]
      H3[Receive response]
      H4([Deliverable: Successful invocation])
      H1 --> H2 --> H3 --> H4
    end

    H --> I
    subgraph I[7. VALIDATE RESULTS]
      I1[Capture creation experience]
      I2[Assess LiteLLM and LLM compatibility]
      I3[Assess Docker and Kubernetes compatibility]
      I4[Assess deployment effort and runtime portability]
      I5[Assess A2A compliance, lock-in, pain points, custom code]
      I1 --> I2 --> I3 --> I4 --> I5
    end

    I --> J
    subgraph J[8. UPDATE EVALUATION MATRIX]
      J1[Mark status: Supported, Supported with customization, Not supported]
      J2[Attach evidence]
      J3[Add screenshots, commands, and observed issues]
      J1 --> J2 --> J3
    end

    J --> K
    subgraph K[9. DOCUMENT FINDINGS]
      K1[Document constraints and limitations]
      K2[Document advantages and recommendations]
      K3[Define best use cases per framework]
      K1 --> K2 --> K3
    end

    K --> L([END])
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
