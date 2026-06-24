# Adaptive Agent Deploy Service

**Purpose:** Isolate all Kubernetes deployment operations from ASL. ASL never calls kubectl or touches K8s resources directly.

## Architecture

```
ASL (/v1/adaptive-agents/deploy endpoint)
  ↓ HTTP POST
Deploy Service (/deploy endpoint)
  ↓ Verifies image exists in registry
  ↓ Creates K8s namespace / ConfigMap / Secret
  ↓ Applies Deployment + Service (+ Ingress for EKS)
  ↓ Waits for pod ready
  ↓ Manages port-forward (local mode only)
  ↓ Registers agent with LiteLLM proxy
  ↓ Returns agent URL + metadata
ASL ← receives result, returns to caller
```

**Key Isolation:** ASL has zero kubectl knowledge. The deploy-service is independently replaceable — swap K8s for ECS Fargate or another runtime without touching ASL.

## Quick Start

```bash
# Start the service (local dev — runs directly, not via Docker)
cd auxiliary-services-layer/src/services/adaptive_agents/deploy-service
uvicorn main:app --host 0.0.0.0 --port 8004

# Check health
curl http://localhost:8004/health

# Or via Docker Compose (mounts ~/.kube for Minikube access)
docker-compose up -d
```

## Configuration

| Variable | Default | Description |
|---|---|---|
| `LITELLM_BASE_URL` | `http://host.docker.internal:4000` | LiteLLM proxy URL for agent registration |
| `LITELLM_API_KEY` | `sk-local-test` | LiteLLM master key |
| `K8S_CPU_REQUEST` | `100m` | Pod CPU request |
| `K8S_MEMORY_REQUEST` | `256Mi` | Pod memory request |
| `K8S_CPU_LIMIT` | `500m` | Pod CPU limit |
| `K8S_MEMORY_LIMIT` | `512Mi` | Pod memory limit |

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
  "agent_id": "c72bf39c-d2c9-496d-9a87-25f80a02832e",
  "agent_url": "http://localhost:54321",
  "namespace": "adaptive-agents",
  "deploy_mode": "local",
  "status": "deployed"
}
```

## Local vs Production

**Local (`deploy_mode: local`):**
- Verifies image at `localhost:5000` (host-side)
- Rewrites image ref to `host.minikube.internal:5000` in the K8s Deployment manifest
- Rewrites `LLM_API_BASE` from `localhost` → `host.minikube.internal` in the K8s Secret
- Creates a `kubectl port-forward` and returns the local port as the agent URL
- Requires `~/.kube/config` pointing at Minikube

**Production (`deploy_mode: eks`):**
- Uses ALB Ingress for public agent URL
- Uses in-cluster ServiceAccount token (no KUBECONFIG mount needed)
- No port-forward management

## K8s Resources Created Per Agent

| Resource | Name pattern |
|---|---|
| ConfigMap | `{agent_id}-config` |
| Secret | `{agent_id}-secret` |
| Deployment | `{agent_id}-deployment` |
| Service | `{agent_id}-service` (ClusterIP, port 8000) |
| Ingress | `{agent_id}-ingress` (EKS only) |

> **DNS-1035:** Agent IDs starting with a digit get an `agent-` prefix prepended to all K8s resource names.

## Why Separate Service?

**Without separate service:**
- ASL would need `kubectl` installed and KUBECONFIG access
- Switching from K8s to ECS would require ASL changes
- Port-forward lifecycle would be coupled to ASL process lifetime

**With separate service:**
- ASL only makes an HTTP call
- Deploy-service can be swapped for a different platform adapter
- Port-forwards survive ASL restarts in local mode
