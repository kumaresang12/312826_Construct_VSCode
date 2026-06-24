# Adaptive Agent Build Service

**Purpose:** Isolate Docker image builds from ASL. ASL never touches agent code on disk.

## Architecture

```
ASL (/v1/adaptive-agents/build endpoint)
  ↓ HTTP POST
Build Service (/build endpoint)
  ↓ Downloads from S3 to its own /tmp
  ↓ Runs BUILD_CMD_TEMPLATE (docker / Buildkit / Kaniko — controlled by env var)
  ↓ Runs PUSH_CMD_TEMPLATE  (or skipped if build cmd already pushed)
  ↓ Returns result
ASL ← receives result, returns to caller
```

**Key Isolation:** Agent code only exists in Build Service's temporary directory, never in ASL.

## Local Dev — Quick Start

### 1. Create your `.env`

```bash
cp .env.example .env
# No edits needed for local dev — defaults use docker + localhost:5000 registry
```

### 2. Start a local registry (if not already running)

```bash
docker run -d -p 5000:5000 --name local-registry registry:2
```

### 3. Inject AWS credentials and start the service

The container needs your AWS session credentials to download agent tarballs from S3.
Since we use SSO-based credentials, inject them from your host session before starting:

```bash
# From the build-service directory:
eval $(python3 -c "
import boto3
c = boto3.session.Session().get_credentials().get_frozen_credentials()
print(f'export AWS_ACCESS_KEY_ID={c.access_key}')
print(f'export AWS_SECRET_ACCESS_KEY={c.secret_key}')
print(f'export AWS_SESSION_TOKEN={c.token}')
") && docker-compose up --build
```

> **Why not just `docker-compose up`?**  
> The container is isolated from your host's `~/.aws` credential provider. The `eval` step
> extracts valid STS tokens from your active session and injects them as env vars.
> Re-run this command when tokens expire (~1 hour).
>
> **Production:** Uses IRSA — credentials are injected automatically by EKS. No `eval` needed.

### 4. Verify

```bash
curl http://localhost:8003/health
# → {"status":"healthy","service":"build-service"}
```

---

## Swapping the Build Tool (SRE)

The build and push commands are fully controlled by two environment variables.
**No Python code changes are needed** — only update `.env` (local) or the K8s ConfigMap (production).

| Variable | Purpose | Placeholders available |
|---|---|---|
| `BUILD_CMD_TEMPLATE` | Command to build the image | `{image_ref}` `{build_context}` `{s3_bucket}` `{s3_key}` |
| `PUSH_CMD_TEMPLATE` | Command to push the image | `{image_ref}` |

Set `PUSH_CMD_TEMPLATE` to empty string when the build command already pushes (e.g. Buildkit `--push` flag).

**Docker (default — local dev):**
```
BUILD_CMD_TEMPLATE=docker build -t {image_ref} {build_context}
PUSH_CMD_TEMPLATE=docker push {image_ref}
```

**Buildkit via `docker buildx` (recommended for production):**
```
BUILD_CMD_TEMPLATE=docker buildx build --push -t {image_ref} {build_context}
PUSH_CMD_TEMPLATE=
```

**Raw `buildctl`:**
```
BUILD_CMD_TEMPLATE=buildctl build --frontend dockerfile.v0 --local context={build_context} --local dockerfile={build_context} --output type=image,name={image_ref},push=true
PUSH_CMD_TEMPLATE=
```

> **ECR authentication:** The service calls `docker login` against ECR before running the build
> command for any non-localhost registry. This works for `docker` and `docker buildx`.
> For raw `buildctl`, configure registry auth in `buildkitd.toml` instead and ignore this step.

---

## API

### GET /health

```json
{"status": "healthy", "service": "build-service"}
```

### POST /build

**Request:**
```json
{
  "agent_id": "aa87e9fc-a78f-4cc6-aa8f-27cca25fbefc",
  "image_ref": "localhost:5000/adaptive-agents/aa87e9fc-a78f-4cc6-aa8f-27cca25fbefc:9c634858",
  "s3_bucket": "riai-dev01-vscode-uploads",
  "s3_key": "construct-adaptive-agent-uploads/<user_id>/<agent_id>.tar.gz"
}
```

**Response (200):**
```json
{
  "image_ref": "localhost:5000/adaptive-agents/aa87e9fc-...:9c634858",
  "build_id": "9c634858",
  "build_output": "=== BUILD OUTPUT ===\n..."
}
```

**Error responses:**
- `500` — build or push failed (stderr included in `detail`)
- `504` — build timed out (10 minute limit)

---

## Local vs Production

| | Local | Production (EKS) |
|---|---|---|
| Registry | `localhost:5000` (local Docker registry) | ECR |
| ECR auth | Skipped | Auto via boto3 before build |
| AWS credentials | STS tokens injected via `eval` | IRSA — automatic |
| Build tool | `docker` CLI via socket mount | Buildkit / Kaniko (set by SRE in ConfigMap) |
| Docker socket | Mounted from host | Not needed with Buildkit daemon |

## Why a Separate Service?

Without this service, ASL would download agent code to its own `/tmp`, violating the
security requirement that ASL never has agent code on disk. Build Service is the only
component that touches agent code — ASL makes a single HTTP call and receives a result.
