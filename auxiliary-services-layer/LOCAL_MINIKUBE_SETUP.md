# Local Minikube Setup — Adaptive Agent Build & Deploy

This guide sets up everything needed to **build** and **deploy** adaptive agents
locally via the Auxiliary Service Layer (ASL), exactly matching the reference
environment. After this you can create agents from your own Integration Hub (IH)
server, build their Docker images into Minikube, deploy them as K8s pods, and have
them auto-registered with a LiteLLM proxy.

> **Platform:** written for macOS (Apple Silicon/Intel). Linux notes are inline.
> Windows users should run everything under WSL2.

---

## 0. Architecture Overview

The ASL is now a **three-service microservice architecture**:

```
Construct Extension
    ↓ (HTTP REST)
ASL (Port 8001)
    ↓ (HTTP)              ↓ (HTTP)
Build Service         Deploy Service
(Port 8003)          (Port 8004)
    ↓                    ↓
Docker Registry      Kubernetes
(localhost:5000)     (Minikube)
```

**Key design**:
- **ASL** (`app` container): Orchestrates, validates tokens, manages state
- **Build Service** (`build-service` container): Builds Docker images, pushes to registry
- **Deploy Service** (`deploy-service` container): Manages Kubernetes deployments, port-forwards

All three services use `docker-compose` and communicate over HTTP. The Build and Deploy services 
need host access (Docker daemon, kubectl config, Minikube registry).

---

## 1. Install the toolchain

Reference versions (known-good — newer patch versions are fine):

| Tool     | Version    | Install (macOS / Homebrew)        |
|----------|------------|-----------------------------------|
| Docker Desktop | 29.2.1+  | Download & run from docker.com    |
| Minikube | v1.38.1+   | `brew install minikube`           |
| kubectl  | v1.35.x+   | `brew install kubectl`            |
| Python   | 3.10+      | `brew install python@3.12`        |
| Poetry   | 2.x        | `curl -sSL https://install.python-poetry.org \| python3 -` |

```bash
# macOS
brew install minikube kubectl
# Docker Desktop: download & run from https://www.docker.com/products/docker-desktop
```

Linux: install Docker Engine, then `minikube`/`kubectl` from their official installers.

**Docker Desktop must be running** before any Minikube command — Minikube uses it as its driver.

---

## 2. Start Minikube (docker driver)

```bash
minikube start --driver=docker --kubernetes-version=v1.35.1 --cpus=4 --memory=6g

# sanity check — all should be "Running"/OK
minikube status
kubectl cluster-info
```

This matches the reference cluster: single node, `docker` driver, Kubernetes `v1.35.1`. 
`--cpus`/`--memory` are recommendations; agent images are ~450 MB each, so 4 CPU / 6 GB leaves 
comfortable headroom for multiple concurrent deployments.

---

## 3. Set up and start the ASL services

### 3a. Get dependencies and create `.env`

```bash
cd auxiliary-services-layer

# Install dependencies
poetry install

# Create .env from example
cp .env.example .env
```

Then **edit `.env`** with values from your Keycloak instance:
- `KEYCLOAK_URL`, `KEYCLOAK_REALM`, `KEYCLOAK_CLIENT_SECRET`
- `ASL_SIGNING_KEY_KID`, `ASL_SIGNING_KEY_PEM` (auto-generated on first run if omitted)
- `IH_URL=http://localhost:8002` (your local Integration Hub)
- AWS credentials (S3 bucket for agent code storage)

**For local dev**, these settings are already sensible:
```bash
BUILDER_LITELLM_BASE_URL=http://host.docker.internal:4000
BUILDER_LITELLM_API_KEY=sk-local-test
AGENT_REGISTRY=localhost:5000/adaptive-agents
```

### 3b. Set up Minikube image registry access

The Build Service needs to push images to a registry. For local dev, use **Minikube's registry addon**:

```bash
# Enable registry addon (creates a pod inside Minikube)
minikube addons enable registry

# Verify it's running
kubectl get all -n kube-system | grep registry
# Should show: pod/registry-...  pod/registry-proxy-...

# Create a local alias (for your shell)
kubectl port-forward -n kube-system svc/registry 5000:80 &
# Registry is now accessible at http://localhost:5000 from host
```

### 3c. Configure Build Service `.env`

In `src/services/adaptive_agents/build-service/`:

```bash
cp .env.example .env
```

Edit `.env`:
```bash
# For Minikube local dev:
BUILD_CMD_TEMPLATE="docker build -t {image_ref} {build_context}"
PUSH_CMD_TEMPLATE="docker push {image_ref}"

# AWS credentials (same as main ASL — used to fetch code from S3)
AWS_REGION=us-east-1
# AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY (optional—uses boto3 default chain)
```

### 3d. Configure Deploy Service `.env`

In `src/services/adaptive_agents/deploy-service/`:

```bash
cp .env.example .env
```

Edit `.env`:
```bash
# For Minikube local deployment:
DEPLOY_VERIFY_CMD_TEMPLATE=kubectl cluster-info
DEPLOY_APPLY_MANIFEST_CMD_TEMPLATE=kubectl apply -f -
DEPLOY_WAIT_READY_CMD_TEMPLATE=kubectl wait --for=condition=ready pod --selector=app={name} --namespace={namespace} --timeout={timeout}s
DEPLOY_PORT_FORWARD_CMD_TEMPLATE=kubectl port-forward service/{service_name} {local_port}:{remote_port} --namespace={namespace}

# LiteLLM fallback (used if Integration Hub doesn't provide it in deploy request)
LITELLM_BASE_URL=http://host.docker.internal:4000
LITELLM_API_KEY=sk-local-test

# Workload resource sizing (conservative for local dev)
K8S_CPU_REQUEST=100m
K8S_MEMORY_REQUEST=256Mi
K8S_CPU_LIMIT=500m
K8S_MEMORY_LIMIT=512Mi
```

### 3e. Inject AWS credentials and start services

The Build Service needs AWS credentials. Use this approach to make them available to docker-compose:

```bash
cd auxiliary-services-layer

# In a terminal, inject AWS credentials into the environment
eval $(python3 -c "
import boto3
try:
    c = boto3.session.Session().get_credentials().get_frozen_credentials()
    print(f'export AWS_ACCESS_KEY_ID={c.access_key}')
    print(f'export AWS_SECRET_ACCESS_KEY={c.secret_key}')
    print(f'export AWS_SESSION_TOKEN={c.token}')
except:
    print('# No AWS credentials available')
")

# Start all three services (from the same shell where you injected credentials)
docker-compose up --build

# You should see:
# ✓ Container postgres
# ✓ Container app                        (ASL on 8001)
# ✓ Container build-service              (on 8003)
# ✓ Container deploy-service             (on 8004)
```

### 3f. Verify all services are healthy

In another terminal:

```bash
# ASL health
curl http://localhost:8001/v1/health
# {"status": "ok"}

# Build Service health
curl http://localhost:8003/health
# {"status":"healthy","service":"build-service"}

# Deploy Service health
curl http://localhost:8004/health
# {"status":"healthy","service":"deploy-service"}

# Docker registry health
curl http://localhost:5000/v2/
# {} (empty JSON is correct)

# Kubernetes is ready
kubectl cluster-info
```

### 3g. Point the extension at your local ASL

In your VS Code extension's `.construct` file:

```jsonc
{
  "auxiliaryServiceUrl": "http://localhost:8001"
  // ...rest of config
}
```

---

## 4. Create, build, and deploy an agent

### Via Integration Hub admin panel:

1. **Create Agent**: Integration Hub generates agent code → stored in S3
2. **Build**: ASL calls Build Service → downloads from S3 → `docker build` → pushes to `localhost:5000/adaptive-agents/<agent_id>:<build_id>`
3. **Deploy**: ASL calls Deploy Service → creates K8s Deployment+Service in `adaptive-agents` namespace → establishes `kubectl port-forward` → registers with LiteLLM

### Via curl (manual test):

```bash
# 1. Create agent from config
curl -X POST http://localhost:8001/v1/adaptive-agents/create \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer <token>" \
  -d '{
    "config": {...},
    "overwrite": true,
    "store_s3": true,
    "in_memory_rendering": true
  }'
# → {agent_id, docker_image, agent_url, ...}

# 2. Build Docker image
curl -X POST http://localhost:8001/v1/adaptive-agents/build \
  -H "Authorization: Bearer <token>" \
  -d '{"agent_id": "<uuid>"}'
# → {image_name: "localhost:5000/adaptive-agents/<uuid>:<build_id>", build_output}

# 3. Deploy to Minikube
curl -X POST http://localhost:8001/v1/adaptive-agents/deploy \
  -H "Authorization: Bearer <token>" \
  -d '{
    "agent_id": "<uuid>",
    "image_name": "localhost:5000/adaptive-agents/<uuid>:<build_id>",
    "namespace": "adaptive-agents",
    "deploy_mode": "local",
    "runtime_secrets": {"LLM_MODEL": "claude-4-6-sonnet", "LLM_API_KEY": "..."},
    "register_to_litellm": true,
    "litellm_url": "http://host.docker.internal:4000",
    "litellm_api_key": "sk-local-test",
    "litellm_model_name": "a2a/my-agent"
  }'
# → {agent_url: "http://localhost:<port>", deployment_name, service_name, registration}
```

---

## 5. Inspect deployments and debug

```bash
NS=adaptive-agents

# See what's deployed in Minikube
kubectl get all -n $NS
kubectl get pods -n $NS -o wide
kubectl describe pod <pod-name> -n $NS
kubectl logs deployment/<agent-id>-deployment -n $NS

# Watch logs in real-time
kubectl logs -f deployment/<agent-id>-deployment -n $NS

# Manually port-forward to an agent
kubectl port-forward service/<agent-id>-service 8080:8000 -n $NS

# Test the agent
curl http://localhost:8080/health

# See registered agents in Minikube registry
kubectl port-forward -n kube-system svc/registry 5000:80 &
curl http://localhost:5000/v2/_catalog
```

### 5a. Test a deployed agent with the helper script

Use the helper script to send a valid A2A JSON-RPC `SendMessage` request to a deployed agent:

```bash
# From repo root
./auxiliary-services-layer/scripts/test_agent_run.sh
```

The script defaults to:
- `AGENT_URL=http://localhost:28080/`
- a supply-chain sample prompt
- `TIMEOUT=60`

Examples:

```bash
# Custom test prompt
./auxiliary-services-layer/scripts/test_agent_run.sh "What is the best mitigation for delayed inbound shipments?"

# Custom agent URL
AGENT_URL=http://localhost:38080/ ./auxiliary-services-layer/scripts/test_agent_run.sh "test"

# Longer timeout
TIMEOUT=90 ./auxiliary-services-layer/scripts/test_agent_run.sh
```

If your service is not already exposed on `localhost`, first port-forward it:

```bash
kubectl port-forward service/<agent-id>-service 28080:8000 -n adaptive-agents
```

URL sharing note:
- `http://localhost:<port>` works only on your own laptop.
- To let teammates access your running port-forward, run with `--address 0.0.0.0` and share `http://<your-laptop-ip>:<port>`.
- For stable team access, expose through Ingress/LoadBalancer with DNS.

---

## 6. Debugging common issues

| Symptom | Cause / Fix |
|---|---|
| `docker-compose up` fails with "Cannot connect to Docker daemon" | Docker Desktop not running — start it first |
| Build Service fails: `docker: command not found` | Docker daemon not accessible inside build-service container — check docker.sock mount and permissions |
| Deploy Service fails: `kubectl: command not found` or cluster unreachable | `~/.kube/config` or `~/.minikube` not properly mounted — check volume mounts in docker-compose |
| Build succeeds but Deploy says "Deploy target unreachable" | `DEPLOY_VERIFY_CMD_TEMPLATE` command failing (usually `kubectl cluster-info`) — verify K8s cluster is running |
| Pod won't start (`CrashLoopBackOff`) | Check `kubectl logs` for the pod — usually missing LLM credentials or agent code issues |
| Agent pod can't reach LiteLLM proxy | When using `local` mode, agent sees `host.docker.internal` not `localhost` — Deploy Service auto-rewrites this |
| Agent image pulls from registry but fails: `ErrImagePull` or `ImagePullBackOff` | Image not in registry; rebuild agent or check registry connectivity |
| ASL can't connect to Build/Deploy services | Services on 8003/8004 not exposed — check `docker ps` and port bindings |
| Build or Deploy service crashes immediately | Check their logs: `docker logs <container-id>` — likely missing `.env` or Keycloak auth failure |
| Minikube registry addon not working | Run `minikube addons enable registry` and verify pod status in `kube-system` namespace |

---

## 7. TL;DR — Quick setup

```bash
# one-time setup
brew install minikube kubectl
cd auxiliary-services-layer
poetry install
cp .env.example .env                           # Edit with Keycloak/S3 values
minikube start --driver=docker --kubernetes-version=v1.35.1 --cpus=4 --memory=6g
minikube addons enable registry

# every session
# Terminal 1: Start services (with AWS credentials injected)
eval $(python3 -c "
import boto3; c = boto3.session.Session().get_credentials().get_frozen_credentials()
print(f'export AWS_ACCESS_KEY_ID={c.access_key}')
print(f'export AWS_SECRET_ACCESS_KEY={c.secret_key}')
print(f'export AWS_SESSION_TOKEN={c.token}')
") && docker-compose up --build

# Terminal 2: Port-forward registry + verify services
kubectl port-forward -n kube-system svc/registry 5000:80 &
curl http://localhost:8001/v1/health  # ASL
curl http://localhost:8003/health     # Build Service
curl http://localhost:8004/health     # Deploy Service
curl http://localhost:5000/v2/        # Registry
```

---

## 8. Architecture deep-dive

### ASL (Port 8001)

- **Orchestration**: Routes `/adaptive-agents/*` requests to Build (8003) and Deploy (8004) services
- **Authentication**: Validates Keycloak tokens, performs On-Behalf-Of (OBO) token exchange for IH
- **State**: PostgreSQL database stores agent metadata and deployment state
- **No direct filesystem access**: All code managed by Build/Deploy services or S3

### Build Service (Port 8003)

- **Isolation**: Runs in separate container with Docker daemon access
- **Process**:
  1. Receives agent_id from ASL
  2. Downloads agent code tarball from S3 to its own `/tmp`
  3. Extracts and runs `docker build`
  4. Pushes to registry (localhost:5000)
  5. Returns image reference to ASL
- **No Kubernetes access**: Only talks to Docker/registry
- **AWS credentials**: Injected via shell `eval` before docker-compose startup

### Deploy Service (Port 8004)

- **Isolation**: Runs in separate container with Kubernetes access (via ~/.kube mounted inside container)
- **Process**:
  1. Receives agent image reference from ASL
  2. Creates namespace if needed
  3. Renders Jinja2 K8s manifests (deployment, service, configmap, secret)
  4. Applies manifests with `kubectl apply -f -`
  5. Waits for pod readiness (configurable timeout)
  6. For local mode: Creates persistent `kubectl port-forward`
  7. Returns agent URL to ASL
- **No Docker access**: Only talks to Kubernetes API
- **LiteLLM registration**: Best-effort POST to LiteLLM proxy (doesn't fail deploy)

### Minikube Registry

- **Addon**: `kubectl apply` enables registry pod inside kube-system namespace
- **Port-forward**: `kubectl port-forward` makes it accessible as localhost:5000 from your host
- **Image storage**: Persists inside Minikube cluster (survives container restarts)
- **Pull policy**: Deploy Service uses `imagePullPolicy: Never` (images must exist in registry)
