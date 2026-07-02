# Adaptive Agents — Developer Guide

This folder contains the core logic and two sidecar services for Adaptive Agents:

- **ASL** (`src/`) — the main Auxiliary Services Layer at `http://localhost:8001`
- **Build Service** (`build-service/`) — builds Docker images, runs at `http://localhost:8003`
- **Deploy Service** (`deploy-service/`) — deploys to Kubernetes, runs at `http://localhost:8004`

ASL owns the three public endpoints. It calls the Build and Deploy services internally — you don't call them directly.

---

## Prerequisites

### 1. Start infrastructure dependencies

**Docker registry** (required for build + deploy):

```bash
docker run -d -p 5000:5000 --restart=always --name registry registry:2
```

**Minikube** (required for local deploy):

```bash
minikube start
kubectl create namespace adaptive-agents --dry-run=client -o yaml | kubectl apply -f -
```

**LiteLLM** (required for deploy when `register_to_litellm: true`):

LiteLLM is an external dependency not defined in this repo. Start it however your team provisions it locally (typically on port 4000 with master key `sk-local-test`). If you don't have it running, pass `"register_to_litellm": false` in the `/deploy` request body to skip registration.

---

### 2. Start the three services

**ASL** (also starts Postgres automatically via docker-compose):

```bash
# from auxiliary-services-layer/
docker-compose up
```

**Build Service** — AWS credentials must be exported to the shell first, since the service pulls agent tarballs from S3:

```bash
# from build-service/
eval $(aws configure export-credentials --format env)
docker-compose up
```

If your AWS CLI is older than v2.8, use the boto3 fallback:

```bash
eval $(python3 -c "
import boto3
c = boto3.session.Session().get_credentials().get_frozen_credentials()
print(f'export AWS_ACCESS_KEY_ID={c.access_key}')
print(f'export AWS_SECRET_ACCESS_KEY={c.secret_key}')
print(f'export AWS_SESSION_TOKEN={c.token}')
")
docker-compose up
```

**Deploy Service** — requires `MINIKUBE_HOME` set in `deploy-service/.env` (it mounts your Minikube certs into the container):

```bash
# Confirm the value matches your local path:
grep certificate-authority ~/.kube/config | head -1
# Then edit deploy-service/.env: MINIKUBE_HOME=/Users/<you>/.minikube

# from deploy-service/
docker-compose up
```

| Service | Default port |
|---------|-------------|
| ASL | 8001 |
| Build Service | 8003 |
| Deploy Service | 8004 |

---

### 3. Get a Bearer token

**Option A — Disable auth (local dev only).** Set `KEYCLOAK_ENABLED=false` in `auxiliary-services-layer/.env` and restart the ASL. No token needed.

**Option B — Client credentials (scripted testing).** Fetch a token directly from Keycloak:

```bash
export TOKEN=$(curl -s -X POST \
  "https://dev01.riai-le.accenture.com/keycloak/realms/riai-sec/protocol/openid-connect/token" \
  -H "Content-Type: application/x-www-form-urlencoded" \
  -d "grant_type=client_credentials" \
  -d "client_id=construct-backend-core" \
  -d "client_secret=$(grep KEYCLOAK_CLIENT_SECRET auxiliary-services-layer/.env | cut -d= -f2)" \
  | jq -r '.access_token')
```

**Option C — Construct extension (intended user flow).** Sign in via the Construct extension; it performs the PKCE flow and issues a token bound to your user identity.

---

## Endpoint 1 — Create

**`POST /v1/adaptive-agents/create`**

Generates the agent's source code from a configuration object, uploads a `context.tar.gz` to S3, and returns the `agent_id` you need for the next two steps.

```bash
curl -s -X POST http://localhost:8001/v1/adaptive-agents/create \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "config": {
      "agent": {
        "id": "my_weather_agent",
        "domain": "weather",
        "name": "Weather Agent",
        "description": "Answers weather-related questions.",
        "provider": {"name": "MyOrg"}
      },
      "server": {
        "bind_host": "0.0.0.0",
        "public_host": "localhost",
        "port": 8000
      },
      "skills": [
        {
          "id": "get_weather",
          "name": "Get Weather",
          "description": "Returns current weather for a city.",
          "tags": ["weather"],
          "examples": ["What is the weather in London?"]
        }
      ],
      "runtime": {
        "system_prompt": "You are a helpful weather assistant."
      },
      "runtime_secrets": {
        "LLM_MODEL": "bedrock-claude-sonnet-4-6"
      },
      "tools": [
        {
          "name": "fetch_weather",
          "description": "Fetches weather data for a given city.",
          "parameters": [
            {"name": "city", "type": "str", "description": "City name"}
          ]
        }
      ]
    },
    "overwrite": true,
    "store_s3": true,
    "in_memory_rendering": true
  }' | jq .
```

**Response** (HTTP 201):

```json
{
  "agent_id": "my_weather_agent",
  "output_folder": "tmp/agents/my_weather_agent",
  "output_path": null,
  "agent_url": "http://localhost:8000",
  "docker_image": "localhost:5000/adaptive-agents/my_weather_agent:latest",
  "s3_prefix": "construct-adaptive-agent-uploads/<user_id>/my_weather_agent"
}
```

Save `agent_id` — you'll pass it to `/build` and `/deploy`.

---

## Endpoint 2 — Build

**`POST /v1/adaptive-agents/build`**

Tells the Build Service to pull the agent tarball from S3, run `docker build`, and push the image to the registry. The ASL calls the Build Service at `http://localhost:8003` internally.

```bash
curl -s -X POST http://localhost:8001/v1/adaptive-agents/build \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "agent_id": "my_weather_agent"
  }' | jq .
```

**Response** (HTTP 202):

```json
{
  "image_name": "localhost:5000/adaptive-agents/my_weather_agent:<build_id>",
  "build_id": "a1b2c3d4",
  "build_output": "=== BUILD OUTPUT ===\n..."
}
```

Save `image_name` — you'll pass it to `/deploy`.

> **Note:** The first build takes a few minutes. Subsequent builds are faster due to Docker layer caching. If you see a registry error, make sure the local registry is running: `docker run -d -p 5000:5000 --restart=always --name registry registry:2`

---

## Endpoint 3 — Deploy

**`POST /v1/adaptive-agents/deploy`**

Deploys the built image to Kubernetes (Minikube locally, EKS in production) and registers the agent with LiteLLM. The ASL calls the Deploy Service at `http://localhost:8004` internally.

### Local (Minikube)

```bash
curl -s -X POST http://localhost:8001/v1/adaptive-agents/deploy \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "agent_id": "my_weather_agent",
    "image_name": "localhost:5000/adaptive-agents/my_weather_agent:<build_id>",
    "deploy_mode": "local",
    "namespace": "adaptive-agents",
    "register_to_litellm": true,
    "litellm_url": "http://localhost:4000",
    "litellm_api_key": "sk-local-test",
    "health_timeout": 120
  }' | jq .
```

### EKS

```bash
curl -s -X POST http://localhost:8001/v1/adaptive-agents/deploy \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "agent_id": "my_weather_agent",
    "image_name": "<ecr-account>.dkr.ecr.us-east-1.amazonaws.com/adaptive-agents/my_weather_agent:<build_id>",
    "deploy_mode": "eks",
    "namespace": "adaptive-agents",
    "register_to_litellm": true,
    "litellm_url": "http://litellm.internal:4000",
    "litellm_api_key": "sk-prod-key",
    "agent_public_url": "https://my-weather-agent.example.com/",
    "health_timeout": 180
  }' | jq .
```

**Response** (HTTP 200):

```json
{
  "image_name": "localhost:5000/adaptive-agents/my_weather_agent:<build_id>",
  "deployment_name": "my-weather-agent-deployment",
  "service_name": "my-weather-agent-service",
  "namespace": "adaptive-agents",
  "agent_url": "http://my-weather-agent-service.adaptive-agents.svc.cluster.local:8000",
  "registration": {
    "status": "registered",
    "litellm_url": "http://localhost:4000",
    "registered_agent_url": "http://localhost:<forwarded_port>/"
  },
  "registered_agent_url": "http://localhost:<forwarded_port>/"
}
```

---

## Typical end-to-end flow

```
POST /v1/adaptive-agents/create   →  agent_id, s3_prefix
POST /v1/adaptive-agents/build    →  image_name
POST /v1/adaptive-agents/deploy   →  agent_url, registered_agent_url
```

---

## Key request fields

### `/create` — `config` object

| Field | Required | Description |
|-------|----------|-------------|
| `agent.id` | Yes | Snake-case identifier, used as K8s resource name prefix |
| `agent.domain` | Yes | Domain classification (e.g. `weather`, `finance`) |
| `agent.name` | Yes | Human-readable display name |
| `agent.description` | Yes | What the agent does |
| `server.bind_host` | Yes | Interface the agent binds on inside the container (use `"0.0.0.0"`) |
| `server.public_host` | Yes | Hostname exposed outside the container |
| `server.port` | Yes | Port the agent listens on (always 8000 inside the container) |
| `skills` | Yes | At least one skill with `id`, `name`, `description`, `tags`, `examples` |
| `runtime.system_prompt` | Yes | The LLM system prompt |
| `runtime_secrets` | No | Secrets injected as K8s Secret (e.g. `LLM_MODEL`, API keys) |
| `tools` | No | Tool definitions with `name`, `description`, `parameters` |

### `/deploy` — key fields

| Field | Default | Description |
|-------|---------|-------------|
| `deploy_mode` | `local` | `local` (Minikube) or `eks` |
| `namespace` | `adaptive-agents` | K8s namespace |
| `register_to_litellm` | `true` | Whether to register with LiteLLM after deploy |
| `litellm_url` | env `LITELLM_BASE_URL` | LiteLLM proxy URL |
| `litellm_api_key` | env `LITELLM_API_KEY` | LiteLLM admin key |
| `agent_public_url` | auto (port-forward) | Override URL registered in LiteLLM (required for EKS) |
| `health_timeout` | `120` | Seconds to wait for agent health before registering |

---

## Troubleshooting

| Symptom | Likely cause | Fix |
|---------|-------------|-----|
| `500 Build failed: Build Service unreachable` | Build Service not running | Start `docker-compose up` in `build-service/` |
| `500 Build failed: Unable to locate credentials` | AWS credentials not in shell when Build Service started | Export credentials with `eval $(aws configure export-credentials --format env)` then restart Build Service |
| `500 Deploy Service unreachable` | Deploy Service not running | Start `docker-compose up` in `deploy-service/` |
| `500 Build failed: Push failed` | Local registry not running | `docker run -d -p 5000:5000 --name registry registry:2` |
| `500 Deploy target unreachable` | Minikube not running | `minikube start` |
| `401 Unauthorized` | Expired or missing token | Re-authenticate via Construct extension |
| `409 Conflict` | Agent folder already exists | Pass `"overwrite": true` in the create request |
| Agent pod stuck in `ImagePullBackOff` | Image not in registry Minikube can see | Run `minikube image load <image_name>` or use `eval $(minikube docker-env)` before building |