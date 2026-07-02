# Local Minikube Setup — Adaptive Agent Build & Deploy

This guide sets up everything needed to **build** and **deploy** adaptive agents
locally via the Auxiliary Service Layer (ASL), exactly matching the reference
environment. After this you can create agents from your own Integration Hub (IH)
server, build their Docker images into Minikube, deploy them as K8s pods, and have
them auto-registered with a LiteLLM proxy.

> **Platform:** written for macOS (Apple Silicon/Intel). Linux notes are inline.
> Windows users should run everything under WSL2.

---

## 0. Why this shape

The ASL `/build` and `/deploy` endpoints shell out to `docker`, `minikube`, and
`kubectl` **on your host**, and the build step requires the ASL process to be
pointed at **Minikube's Docker daemon**. Because of that:

- The ASL must run **natively** (`python3 start_server.py`), **not** in
  docker-compose. (docker-compose can't easily reach the host's Minikube/kubectl.)
- You must run `eval $(minikube docker-env)` in the **same shell**, **before**
  launching the ASL. The build endpoint explicitly verifies this and fails
  otherwise (`Not using Minikube Docker`).

---

## 1. Install the toolchain

Reference versions (known-good — newer patch versions are fine):

| Tool     | Version    | Install (macOS / Homebrew)        |
|----------|------------|-----------------------------------|
| Docker   | 29.2.1     | Docker Desktop (download & run)   |
| Minikube | v1.38.1    | `brew install minikube`           |
| kubectl  | v1.35.x    | `brew install kubectl`            |
| Python   | 3.10+      | `brew install python@3.12`        |
| Poetry   | 2.x        | `curl -sSL https://install.python-poetry.org \| python3 -` |

```bash
# macOS
brew install minikube kubectl
# Docker Desktop: install from https://www.docker.com/products/docker-desktop and START it
```

Linux: install Docker Engine, then
`minikube`/`kubectl` from their official .deb/.rpm or `curl` installers.

**Docker Desktop must be running** before any Minikube command — Minikube uses it
as its driver.

---

## 2. Start Minikube (docker driver)

```bash
minikube start --driver=docker --kubernetes-version=v1.35.1 --cpus=4 --memory=6g

# sanity check — all should be "Running"/OK
minikube status
kubectl cluster-info
```

This matches the reference cluster: single node, `docker` driver, Kubernetes
`v1.35.1`. `--cpus`/`--memory` are recommendations; agent images are ~450 MB and
run one pod each, so 4 CPU / 6 GB leaves comfortable headroom.

---

## 3. Get the ASL running (natively)

```bash
cd auxiliary-services-layer

# Install dependencies into a virtualenv
poetry install
```

### 3a. Create your `.env`

```bash
cp .env.example .env
```

Then edit `.env`. **No `BUILDER_*` variables are required** for agent build/deploy:

- The **LiteLLM proxy URL and API key** are supplied by Integration Hub in the
  `/deploy` request (`litellm_url` / `litellm_api_key`) — the ASL only falls back
  to a setting if IH omits them.
- The **agent model** comes from the user via the admin panel (stored in the
  generated agent's `.env` as `LLM_MODEL`).
- The **output directory** is hardcoded to `tmp/agents` in the ASL — not
  configurable.

The `.env` values you *do* need are the ones for the ASL to start and authenticate
the extension: Keycloak client secret, `ASL_SIGNING_KEY_*`, `IH_URL`, and S3.
**DM @nitin for the dev01 Keycloak secret and signing-key values** (noted in
`.env.example`). Point `IH_URL` at your own running Integration Hub (default
`http://localhost:8002`).

> Generated agents are written under `auxiliary-services-layer/tmp/agents/<agent_id>/`
> (gitignored, disposable build artifacts).

### 3b. Launch — order is critical

In a fresh terminal:

```bash
cd auxiliary-services-layer

# 1) Point THIS shell at Minikube's Docker daemon (so `docker build` lands inside
#    the cluster's image store, and imagePullPolicy: Never works).
eval $(minikube docker-env)

# 2) Verify it worked — must contain "minikube"
docker info --format '{{.Name}}'      # -> minikube

# 3) Start the ASL from the SAME shell
poetry run python3 start_server.py
```

The ASL comes up on `http://localhost:8001`. Leave this terminal running.

> ⚠️ If you restart the terminal, you must re-run `eval $(minikube docker-env)`
> before starting the ASL again. A shell without it will fail builds with
> `Not using Minikube Docker. Run: eval $(minikube docker-env)`.

---

## 4. Point the extension at your local ASL

In the VS Code extension's project `.construct` file, the backend/auxiliary URLs
must point at your local ASL:

```jsonc
{
  "auxiliaryServiceUrl": "http://localhost:8001"
  // ...backendUrl also points here; the extension never talks to IH directly.
}
```

Now create an agent from the admin panel → **Build** → **Deploy**. Build produces
a `<agent_id>:latest` image inside Minikube; Deploy creates the Deployment +
ClusterIP Service in the `adaptive-agents` namespace and registers it with LiteLLM.

---

## 5. LiteLLM proxy (post-deploy registration)

After a successful K8s deploy, the ASL:
1. Establishes a persistent `kubectl port-forward` so the agent is reachable at
   `http://localhost:<port>` on your host.
2. Waits for the agent's `/health` to pass.
3. Upserts the agent into the LiteLLM proxy via `POST {litellm_url}/v1/agents`.

The **LiteLLM proxy URL and API key are supplied by Integration Hub** in the
`/deploy` request — they are *not* read from the ASL `.env`. So there's nothing to
configure here on the ASL side; just make sure the LiteLLM proxy that IH points at
is actually reachable from your host. Registration is best-effort: if it fails, the
deploy still succeeds and the response carries `registration.status = "error"`.

---

## 6. Verifying / inspecting deployments

```bash
NS=adaptive-agents

# Images built into Minikube
eval $(minikube docker-env) && docker images

# Deployed agents
kubectl get all -n $NS
kubectl get pods -n $NS -o wide
kubectl logs deployment/<agent-id>-deployment -n $NS

# Manually reach an agent
kubectl port-forward service/<agent-id>-service 8080:<port> -n $NS
```

---

## 7. Common pitfalls

| Symptom | Cause / Fix |
|---|---|
| `Not using Minikube Docker` on build | `eval $(minikube docker-env)` not run in the ASL's shell. Re-run it, restart ASL. |
| `ErrImageNeverPull` on the pod | Image wasn't built into Minikube's daemon (same cause as above). Rebuild. |
| LiteLLM registration fails / connection refused | The LiteLLM proxy URL/key that IH sent in the deploy request is unreachable or wrong from your host. Deploy still succeeds; check `registration.status` in the response. |
| Minikube won't start | Docker Desktop not running, or insufficient resources — raise Docker Desktop's CPU/memory limits. |
| Agent pod `CrashLoopBackOff` | Check `kubectl logs` — usually missing/invalid LLM credentials in the agent's runtime secrets. |
| ASL won't start | Missing `.env` values (Keycloak secret / signing key). Get them from @nitin. |

---

## TL;DR

```bash
# one-time
brew install minikube kubectl          # + Docker Desktop, Python, Poetry
cd auxiliary-services-layer && poetry install && cp .env.example .env   # then fill in .env

# every session
minikube start --driver=docker --kubernetes-version=v1.35.1 --cpus=4 --memory=6g
cd auxiliary-services-layer
eval $(minikube docker-env)
docker info --format '{{.Name}}'        # must say: minikube
poetry run python3 start_server.py      # ASL on :8001
```
