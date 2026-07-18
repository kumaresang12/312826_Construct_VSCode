# Deploy Service — Abstraction Design

> **Goal:** Agents must run on any infrastructure — Minikube today, EKS in production, AKS or ECS tomorrow. Adding a new target must require zero changes to core business logic and, for production environments, zero Python: an SRE writes shell scripts, sets an env var, and it works.

---

## Two Independent Axes

The deploy-service has two configuration axes that are set independently:

| Axis | Question | Controlled by |
|---|---|---|
| **Where the service itself runs** | How is `deploy-service` hosted? | `docker-compose` · `Minikube K8s` · `EKS K8s` |
| **Where agents get deployed** | Which backend handles agent workloads? | `DEPLOY_DEFAULT_MODE` env var |

A deploy-service running inside Minikube can still deploy agents to EKS — the hosting mode and the agent deployment target are orthogonal.

---

## The Four-Layer Design

```mermaid
graph TB

    ASL["ASL Caller<br/>POST /deploy<br/>zero platform knowledge"]

    subgraph HOST["Deploy Service Hosting - adaptive-agents-system namespace"]
        H_DC["docker-compose<br/>host network, mounted kube config<br/>local dev"]
        H_MK["Minikube K8s<br/>adaptive-agents-system ns<br/>ServiceAccount and ClusterRole RBAC"]
        H_EKS["EKS K8s<br/>adaptive-agents-system ns<br/>In-cluster ServiceAccount"]
    end

    subgraph L1["Layer 1 - Orchestrator - never changes"]
        MAIN["main.py<br/>verify, apply manifests, wait, register LiteLLM<br/>calls DeployBackend interface only - no if/else per platform"]
    end

    subgraph L2["Layer 2 - Manifest Generation - never changes"]
        MANIFESTS["manifests.py - Jinja2 renderer<br/>returns a plain YAML string - backend-agnostic<br/>DEPLOY_TEMPLATE_DIR swaps template sets for any platform"]
    end

    subgraph L3["Layer 3 - Backend Interface and Implementations"]
        ABC["DeployBackend ABC<br/>verify, verify_image, apply_manifest<br/>wait_for_ready, rewrite_image, rewrite_secrets<br/>resolve_agent_access, cleanup_on_error"]

        LOCAL["MinikubeBackend - local.py<br/>rewrite_image: rewrites localhost to host.minikube.internal<br/>mutates Python dict before YAML is serialised<br/>resolve_agent_access: spawns port-forward subprocess<br/>holds Popen handle per agent in Python memory"]

        SCRIPT_BE["ScriptDrivenBackend - script_driven.py<br/>single backend for all production platforms<br/>each method calls scripts/ENV/script.sh by name convention<br/>rewrite_image and rewrite_secrets are no-ops<br/>resolve_agent_access reads stable cloud DNS - no subprocess<br/>new platform = new scripts directory only - zero Python"]

        ABC --> LOCAL
        ABC --> SCRIPT_BE
    end

    subgraph L4["Layer 4 - Shell Scripts - SRE owned - no Python required"]
        SH_LOCAL["scripts/local/<br/>verify.sh, apply.sh<br/>wait-ready.sh, port-forward.sh<br/>kubectl"]
        SH_EKS["scripts/eks/<br/>verify.sh, apply.sh<br/>wait-ready.sh, get-url.sh<br/>kubectl and aws CLI"]
        SH_AKS["scripts/aks/<br/>verify.sh, apply.sh<br/>wait-ready.sh, get-url.sh<br/>kubectl and az CLI"]
        SH_ECS["scripts/ecs/<br/>verify.sh, apply.sh<br/>wait-ready.sh, get-url.sh<br/>aws ecs CLI"]
        SH_NEXT["scripts/any-new-platform/<br/>verify.sh, apply.sh<br/>wait-ready.sh, get-url.sh<br/>any CLI - no Python changes needed"]
    end

    subgraph NS["Agent Workloads - adaptive-agents namespace"]
        T1["Minikube cluster<br/>no cloud LB<br/>port-forward is the only access path"]
        T2["EKS cluster<br/>LoadBalancer and ALB Ingress<br/>stable DNS - cloud provisioned"]
        T3["AKS cluster<br/>LoadBalancer and AGIC Ingress<br/>stable DNS - cloud provisioned"]
        T4["ECS Fargate<br/>Cloud Map and ALB<br/>stable DNS - cloud provisioned"]
        T5["Any new platform<br/>stable DNS - cloud provisioned<br/>add scripts dir and set env var - done"]
    end

    ASL --> H_DC
    ASL --> H_MK
    ASL --> H_EKS
    H_DC --> MAIN
    H_MK --> MAIN
    H_EKS --> MAIN
    MAIN --> MANIFESTS
    MANIFESTS --> MAIN
    MAIN --> ABC
    LOCAL --> SH_LOCAL
    SCRIPT_BE --> SH_EKS
    SCRIPT_BE --> SH_AKS
    SCRIPT_BE --> SH_ECS
    SCRIPT_BE --> SH_NEXT
    SH_LOCAL --> T1
    SH_EKS --> T2
    SH_AKS --> T3
    SH_ECS --> T4
    SH_NEXT --> T5

    classDef caller fill:#fee2e2,stroke:#dc2626,color:#450a0a
    classDef host fill:#fce7f3,stroke:#be185d,color:#500724
    classDef l1 fill:#dbeafe,stroke:#3b82f6,color:#1e3a5f
    classDef l2 fill:#ede9fe,stroke:#7c3aed,color:#2e1065
    classDef l3 fill:#d1fae5,stroke:#059669,color:#064e3b
    classDef localL3 fill:#d1fae5,stroke:#ea580c,stroke-width:3px,color:#064e3b
    classDef localL4 fill:#fef3c7,stroke:#ea580c,stroke-width:3px,color:#451a03
    classDef localTgt fill:#f1f5f9,stroke:#ea580c,stroke-width:3px,color:#334155
    classDef prodL3 fill:#d1fae5,stroke:#ca8a04,stroke-width:3px,color:#064e3b
    classDef prodL4 fill:#fef3c7,stroke:#ca8a04,stroke-width:3px,color:#451a03
    classDef prodTgt fill:#fefce8,stroke:#ca8a04,stroke-width:3px,color:#713f12

    class ASL caller
    class H_DC,H_MK,H_EKS host
    class MAIN l1
    class MANIFESTS l2
    class ABC l3
    class LOCAL localL3
    class SH_LOCAL localL4
    class T1 localTgt
    class SCRIPT_BE prodL3
    class SH_EKS,SH_AKS,SH_ECS,SH_NEXT prodL4
    class T2,T3,T4,T5 prodTgt
```

**Orange border** — local / Minikube path, where Layer 3 carries real logic (image rewriting, port-forward state).
**Yellow border** — production path, driven entirely by `ScriptDrivenBackend` and shell scripts with no Python platform logic.

---

## Why This Abstraction Exists

Without it, every new deployment target forces a change to `main.py` — an `if/else` block to pick the right script directory, rewrite logic conditional on the platform, access resolution branching on environment. Platform knowledge bleeds into the orchestrator, making every new environment a regression risk for every existing one.

The four-layer design prevents this by enforcing a strict boundary: `main.py` calls eight interface methods and nothing else. It does not know whether it is talking to Minikube, EKS, or AKS. All platform knowledge is confined to Layer 3 and below, and for production environments it is confined entirely to shell scripts in Layer 4.

---

## Layer by Layer

### Layer 1 — Orchestrator (`main.py`) — never changes

Sequences every deployment: verify image, apply manifests, wait for readiness, register with LiteLLM. Calls the `DeployBackend` interface methods exclusively. Contains no `if/else` per platform and is never modified when a new environment is added.

### Layer 2 — Manifest Generation (`manifests.py`) — never changes

Renders Jinja2 templates into a plain YAML string given image URL, namespace, and resource names. Has no knowledge of the backend. The template directory is controlled by `DEPLOY_TEMPLATE_DIR`, so non-Kubernetes platforms (ECS task definitions, Nomad jobs) can reuse the same rendering pipeline by pointing at a different template set — no code change required.

### Layer 3 — Backend Interface and Implementations (`backends/`)

The `DeployBackend` abstract class defines the eight-method contract that Layer 1 calls. Two implementations exist:

**`MinikubeBackend` — local.py (orange path)**
The only backend with substantive Python logic, required by two problems unique to local dev. First, image URLs referencing `localhost:5000` are unreachable inside the Minikube VM and must be rewritten to `host.minikube.internal:5000` in the Python manifest dict before it is serialised to YAML — this mutation must happen before the YAML string exists. Second, Minikube provisions no external IP, so `resolve_agent_access` must spawn a `kubectl port-forward` subprocess and hold its `Popen` handle in memory across requests so it can be killed on error or cleanup. A shell script cannot hold that state.

**`ScriptDrivenBackend` — script_driven.py (yellow path)**
A single backend that covers every production platform. It implements all eight methods by calling `scripts/{env}/script.sh` by naming convention — no platform logic of its own. `rewrite_image` and `rewrite_secrets` are no-ops because cloud registries (ECR, ACR) are addressed directly and IAM/IRSA handles auth. `resolve_agent_access` reads the LoadBalancer or Ingress hostname that the cloud controller provisions automatically — no subprocess, no handle, no state. Adding a new production target requires only a new scripts directory; this file is never touched.

### Layer 4 — Shell Scripts (`scripts/{env}/`) — SRE-owned

Every CLI invocation lives here and only here. Python never constructs a CLI command directly. Each environment directory contains four scripts with fixed names:

| Script | Responsibility |
|---|---|
| `verify.sh` | Confirm image exists in the registry |
| `apply.sh` | Apply the manifest YAML to the target platform |
| `wait-ready.sh` | Poll until the workload is healthy |
| `get-url.sh` (prod) / `port-forward.sh` (local) | Expose the deployed agent |

SREs can change any invocation — swap `kubectl` for Helm, add retry logic, change wait strategy — by editing a script. No Python review required. Whether a script change also requires an image rebuild depends on how scripts are delivered: baked into the image means a rebuild and redeploy; mounted via a ConfigMap volume means only a ConfigMap update and rolling restart. Either way, no developer involvement and no Python changes.

---

## The Two Paths

### Local / Minikube (orange) — Layer 3 is load-bearing

`MinikubeBackend` exists because local dev has two problems that have no shell-script equivalent: pre-serialisation data mutation (image URL rewriting) and stateful subprocess lifecycle management (port-forward). Removing it would force `main.py` to handle these cases explicitly, which is exactly what the abstraction exists to prevent.

### Production (yellow) — Layer 3 adds no value

For EKS, AKS, ECS, and any future cloud platform, `ScriptDrivenBackend` is the only backend needed. There is nothing to rewrite, nothing to hold in memory, and nothing to manage beyond calling the right scripts. Adding a new production platform is a purely operational task:

```
1.  Write  scripts/<new-platform>/*.sh    # four scripts, any CLI
```

Set `DEPLOY_DEFAULT_MODE=<new-platform>`. No Python changes. No code review needed. An image rebuild is required if scripts are baked into the image (the common default), but that rebuild contains no code changes — only the new script directory.

---

## What Changes When You Add or Switch a Target

### Adding a new production platform

| What changes | What does NOT change |
|---|---|
| `scripts/<new-platform>/` — four shell scripts | `main.py` — never touched |
| `DEPLOY_DEFAULT_MODE` env var | `manifests.py` — shared by all backends |
| | `DeployBackend` ABC contract |
| | `ScriptDrivenBackend` — never touched |
| | ASL — still just `POST /deploy` |

### Switching where the deploy-service itself runs

| What changes | What does NOT change |
|---|---|
| Deployment method (`docker-compose up` vs `kubectl apply -f k8s/`) | Python source code |
| `imagePullPolicy` (`Never` on Minikube, `IfNotPresent` on EKS) | K8s manifests in `k8s/` |
| kubeconfig source (volume mount vs in-cluster ServiceAccount) | `DEPLOY_DEFAULT_MODE` logic |
| Config source (`.env` vs `k8s/configmap.yaml`) | RBAC setup (`k8s/rbac.yaml`) |

---

## Why Shell Scripts Are the Right Interface Boundary

Every target platform has a CLI. Routing all invocations through scripts — rather than calling SDKs or constructing commands in Python — creates a stable, inspectable seam between the service and the platform:

- **No Python SDK dependency per platform.** ECS does not require `boto3` in the Python layer; `aws ecs` handles it from the script. AKS does not require the Azure SDK; `az` does.
- **No Python changes, no developer involvement.** Changing a flag, adding retries, or switching from `kubectl apply` to `helm upgrade` is a one-line script edit. If scripts are baked into the image, that edit still requires a rebuild — but it is a purely operational change with no Python in the loop. Scripts mounted via a ConfigMap volume require only a ConfigMap update.
- **Uniform contract regardless of what lives below.** `apply.sh` accepts a YAML string on stdin and exits 0 on success — the same contract whether the target is Kubernetes, ECS, or something that does not exist yet.
- **Auditable.** Every CLI command that the service executes is visible in a shell script, not buried in Python method calls.
