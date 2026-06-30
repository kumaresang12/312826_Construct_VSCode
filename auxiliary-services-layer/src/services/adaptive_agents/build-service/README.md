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

### 3. Start the service

The container needs access to S3 to download agent tarballs. The `docker-compose.yml`
mounts your `~/.aws` directory into the container so boto3 uses the live SSO token cache
and refreshes credentials automatically — no snapshot/`eval` needed.

Make sure your SSO session is active first:

```bash
aws sso login
aws sts get-caller-identity  # should succeed before continuing
```

Then start the service:

```bash
# From the build-service directory:
docker-compose up --build
```

If you use a non-default AWS profile, export it before starting:

```bash
export AWS_PROFILE=my-profile
docker-compose up --build
```

### Troubleshooting: expired AWS env credentials

If you previously ran `eval $(aws configure export-credentials --format env)`, your shell may hold stale
`AWS_ACCESS_KEY_ID` / `AWS_SESSION_TOKEN` values after expiry.

Fix locally:

```bash
unset AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY AWS_SESSION_TOKEN AWS_SECURITY_TOKEN AWS_CREDENTIAL_EXPIRATION
aws sso login
aws sts get-caller-identity
```

Then restart build-service. The service now retries AWS calls using profile/shared-config credentials when
expired env credentials are detected.

> **Why `~/.aws` mount instead of `eval`?**  
> The old `eval $(aws configure export-credentials ...)` approach snapshots STS tokens as
> static env vars. SSO tokens expire in 1–8 hours, after which the container gets
> `400 Bad Request` from S3 (expired token) and must be restarted with fresh credentials.
> Mounting `~/.aws` lets the container read the live SSO cache and refresh on its own —
> you only need to re-run `aws sso login` when your SSO session itself expires (typically once per day).
>
> **Production:** Uses IRSA — credentials are injected automatically by EKS. No mount needed.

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
