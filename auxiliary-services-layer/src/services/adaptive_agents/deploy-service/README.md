# Adaptive Agent Deploy Service

**Purpose:** Isolate all deployment operations from ASL. ASL never calls deployment tools (kubectl, aws ecs, …) or touches infrastructure resources directly.

## Architecture

```
ASL (/v1/adaptive-agents/deploy endpoint)
  ↓ HTTP POST
Deploy Service (/deploy endpoint)
  ↓ Verifies image exists in registry
  ↓ Ensures namespace / group exists
  ↓ Applies ConfigMap + Secret manifests
  ↓ Applies Deployment + Service (+ Ingress for EKS)
  ↓ Waits for workload to be ready
  ↓ Manages port-forward (local mode only)
  ↓ Registers agent with LiteLLM proxy
  ↓ Returns agent URL + metadata
ASL ← receives result, returns to caller
```

**Key Isolation:** ASL has zero knowledge of the deployment platform. The deploy-service is independently replaceable — swap Minikube for EKS (or ECS tomorrow) by changing `DEPLOY_DEFAULT_MODE` in `.env` and implementing the corresponding backend class.

## Quick Start

```bash
# Copy env template and fill in values
cp .env.example .env

# Start via Docker Compose (mounts ~/.kube for Minikube access)
docker-compose up -d

# Check health
curl http://localhost:8004/health
```

## Swapping the Deployment Backend

The deployment platform is selected by `DEPLOY_DEFAULT_MODE` in `.env`.  All platform-specific logic is encapsulated in a backend class under `backends/`; `main.py` is platform-agnostic.

### Available backends

| `DEPLOY_DEFAULT_MODE` | Backend class | Description |
|---|---|---|
| `local` | `MinikubeBackend` | Minikube + kubectl port-forward |
| `eks` | `EKSBackend` | EKS + ALB Ingress (no port-forward) |
| `ecs` | `ECSBackend` | ECS Fargate + Service Discovery _(not yet built)_ |

### Adding a new backend

1. Write shell scripts in `scripts/<target>/` — one per operation (`verify.sh`, `apply.sh`, `wait-ready.sh`, and any target-specific scripts such as `get-url.sh` or `port-forward.sh`).
2. Create `backends/<target>.py` implementing all methods of `DeployBackend` (see `backends/base.py` for the contract).
3. Register the new class in `backends/__init__.py` → `_BACKENDS` dict.
4. Add the required env vars to `.env.example` under a clearly labelled section.

No changes to `main.py` are needed.

## Configuration Reference

| Variable | Required | Default | Description |
|---|---|---|---|
| `DEPLOY_DEFAULT_MODE` | no | `local` | Backend to use: `local` \| `eks` \| `ecs` |
| `DEPLOY_DEFAULT_NAMESPACE` | no | `adaptive-agents` | K8s namespace agents land in |
| `DEPLOY_K8S_CLUSTER_DOMAIN` | no | `cluster.local` | K8s cluster DNS domain |
| `DEPLOY_REPLICAS` | no | `1` | Pod / task replica count |
| `DEPLOY_IMAGE_PULL_POLICY` | no | `IfNotPresent` | K8s imagePullPolicy (`Always` for EKS/ECR) |
| `DEPLOY_INGRESS_CLASS` | no | `alb` | Ingress class used in EKS mode |
| `LOCAL_K8S_BRIDGE_HOST` | no | `host.minikube.internal` | Hostname Minikube uses to reach the host |
| `MINIKUBE_HOME` | no | — | Absolute path to `.minikube` directory |
| `DEPLOY_TEMPLATE_DIR` | no | bundled `k8s_templates/` | Path to Jinja2 manifest template directory |
| `DEPLOY_CPU_REQUEST` | no | `100m` | Workload CPU request |
| `DEPLOY_MEMORY_REQUEST` | no | `256Mi` | Workload memory request |
| `DEPLOY_CPU_LIMIT` | no | `500m` | Workload CPU limit |
| `DEPLOY_MEMORY_LIMIT` | no | `512Mi` | Workload memory limit |
| `LITELLM_BASE_URL` | no | `http://host.docker.internal:4000` | LiteLLM proxy URL |
| `LITELLM_API_KEY` | no | `sk-local-test` | LiteLLM master key |

## API

### GET /health

```json
{"status": "healthy", "service": "deploy-service"}
```

### POST /deploy

**Request:**
```json
{
  "agent_id": "c72bf39c-d2c9-496d-9a87-25f80a02832e",
  "image_name": "localhost:5000/adaptive-agents/c72bf39c-d2c9-496d-9a87-25f80a02832e:abc123",
  "namespace": "adaptive-agents",
  "deploy_mode": "local",
  "runtime_secrets": {"LLM_MODEL": "...", "LLM_API_KEY": "...", "LLM_API_BASE": "http://localhost:4000"},
  "env_config": {},
  "register_to_litellm": true,
  "health_timeout": 120
}
```

**Response:**
```json
{
  "image_name": "localhost:5000/...",
  "deployment_name": "c72bf39c-...-deployment",
  "service_name": "c72bf39c-...-service",
  "namespace": "adaptive-agents",
  "agent_url": "http://c72bf39c-...-service.adaptive-agents.svc.cluster.local:8000",
  "registration": {"status": "registered", ...},
  "registered_agent_url": "http://localhost:54321"
}
```

## Local vs Production

**Local (`deploy_mode: local`):**
- Verifies image at `localhost:5000` (host-side)
- Rewrites image ref to `host.minikube.internal:5000` in the Deployment manifest
- Rewrites `LLM_API_BASE` from `localhost` → `host.minikube.internal` in the Secret
- Creates a port-forward via `DEPLOY_PORT_FORWARD_CMD_TEMPLATE` and returns the local port as the agent URL
- Requires `~/.kube/config` pointing at Minikube

**Production (`deploy_mode: eks`):**
- Uses ALB Ingress for public agent URL (resolved via `DEPLOY_GET_URL_CMD_TEMPLATE`)
- Uses in-cluster ServiceAccount token (no KUBECONFIG mount needed)
- No port-forward management

## Manifest Templates

Templates live in `DEPLOY_TEMPLATE_DIR` (default: `k8s_templates/`) and are rendered with Jinja2.

| Template | Purpose |
|---|---|
| `namespace.yaml.j2` | Target namespace |
| `configmap.yaml.j2` | Non-secret env config |
| `secret.yaml.j2` | Sensitive credentials (values base64-encoded by service) |
| `deployment.yaml.j2` | Workload pod spec |
| `service.yaml.j2` | Internal ClusterIP service |
| `ingress.yaml.j2` | Public ingress (EKS only) |

To use a different platform, point `DEPLOY_TEMPLATE_DIR` at a directory containing equivalent templates for that platform.

## Resources Created Per Agent

| Resource | Name pattern |
|---|---|
| ConfigMap | `{agent_id}-config` |
| Secret | `{agent_id}-secret` |
| Deployment | `{agent_id}-deployment` |
| Service | `{agent_id}-service` |
| Ingress | `{agent_id}-ingress` (EKS / `deploy_mode: eks` only) |

> **Naming:** Agent IDs starting with a digit get an `agent-` prefix prepended (DNS-1035 compliance).

## Why Separate Service?

**Without separate service:**
- ASL would need the deployment tool installed and credentials configured
- Switching from K8s to ECS would require ASL changes
- Port-forward lifecycle would be coupled to ASL process lifetime

**With separate service:**
- ASL only makes an HTTP call — zero platform knowledge
- Deploy-service can be swapped for a different platform adapter
- Port-forwards survive ASL restarts in local mode
