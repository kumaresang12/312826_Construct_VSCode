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

**Key Isolation:** ASL has zero knowledge of the deployment platform. The deploy-service is independently replaceable — swap Kubernetes for ECS Fargate or anything else by changing environment variables, with no code changes.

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

The deployment platform is selected entirely via environment variables.  There are **no code changes** needed to switch backends — the same approach used by the build-service for Docker → Buildkit.

### Kubernetes (default)

```bash
DEPLOY_APPLY_MANIFEST_CMD_TEMPLATE=kubectl apply -f -
DEPLOY_WAIT_READY_CMD_TEMPLATE=kubectl wait --for=condition=ready pod --selector=app={name} --namespace={namespace} --timeout={timeout}s
DEPLOY_GET_URL_CMD_TEMPLATE=kubectl get ingress {name}-ingress -n {namespace} -o jsonpath={.status.loadBalancer.ingress[0].hostname}
DEPLOY_VERIFY_CMD_TEMPLATE=kubectl cluster-info
DEPLOY_PORT_FORWARD_CMD_TEMPLATE=kubectl port-forward service/{service_name} {local_port}:{remote_port} --namespace={namespace}
DEPLOY_TEMPLATE_DIR=<bundled k8s_templates/>
```

### ECS Fargate (example)

```bash
DEPLOY_APPLY_MANIFEST_CMD_TEMPLATE=aws ecs register-task-definition --cli-input-json {manifest_file}
DEPLOY_WAIT_READY_CMD_TEMPLATE=aws ecs wait services-stable --cluster {namespace} --services {name}
DEPLOY_GET_URL_CMD_TEMPLATE=/scripts/get-ecs-task-url.sh {name} {namespace}
DEPLOY_VERIFY_CMD_TEMPLATE=aws ecs list-clusters
DEPLOY_PORT_FORWARD_CMD_TEMPLATE=
DEPLOY_TEMPLATE_DIR=/app/ecs_templates
```

### Using a file-based manifest tool

If the tool requires a file path instead of stdin, use `{manifest_file}` in the apply template:

```bash
DEPLOY_APPLY_MANIFEST_CMD_TEMPLATE=nomad job run {manifest_file}
```

The service writes the manifest to a temp file and substitutes the path automatically.

## Configuration Reference

| Variable | Required | Default | Description |
|---|---|---|---|
| `DEPLOY_APPLY_MANIFEST_CMD_TEMPLATE` | **yes** | — | Command to apply a workload manifest |
| `DEPLOY_WAIT_READY_CMD_TEMPLATE` | **yes** | — | Command to poll for workload readiness |
| `DEPLOY_GET_URL_CMD_TEMPLATE` | **yes** | — | Command to get the deployed workload URL |
| `DEPLOY_VERIFY_CMD_TEMPLATE` | no | `""` (skip) | Command to verify deploy target connectivity |
| `DEPLOY_PORT_FORWARD_CMD_TEMPLATE` | no | `""` (skip) | Command to start a port-forward (local mode) |
| `DEPLOY_TEMPLATE_DIR` | no | bundled `k8s_templates/` | Path to Jinja2 manifest template directory |
| `LITELLM_BASE_URL` | no | `http://host.docker.internal:4000` | LiteLLM proxy URL |
| `LITELLM_API_KEY` | no | `sk-local-test` | LiteLLM master key |
| `K8S_CPU_REQUEST` | no | `100m` | Workload CPU request |
| `K8S_MEMORY_REQUEST` | no | `256Mi` | Workload memory request |
| `K8S_CPU_LIMIT` | no | `500m` | Workload CPU limit |
| `K8S_MEMORY_LIMIT` | no | `512Mi` | Workload memory limit |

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
