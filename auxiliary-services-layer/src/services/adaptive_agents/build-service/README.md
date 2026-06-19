# Adaptive Agent Build Service

**Purpose:** Isolate Docker image builds from ASL. ASL never touches agent code on disk.

## Architecture

```
ASL (/v1/adaptive-agents/build endpoint)
  ↓ HTTP POST
Build Service (/build endpoint)
  ↓ Downloads from S3 to its own /tmp
  ↓ Runs docker build + push
  ↓ Returns result
ASL ← receives result, returns to caller
```

**Key Isolation:** Agent code only exists in Build Service's temporary directory, never in ASL.

## Quick Start

```bash
# Start the service
cd auxiliary-services-layer/build-service
docker-compose up -d

# Check health
curl http://localhost:8003/health

# View logs
docker-compose logs -f
```

## API

### POST /build

**Request:**
```json
{
  "agent_id": "weather_agent_3f9a1c2b",
  "image_ref": "localhost:5000/adaptive-agents/weather_agent_3f9a1c2b:abc123",
  "s3_bucket": "riai-dev01-vscode-uploads",
  "s3_key": "construct-agent-uploads/weather_agent_3f9a1c2b/src/context.tar.gz"
}
```

**Response:**
```json
{
  "image_ref": "localhost:5000/adaptive-agents/weather_agent_3f9a1c2b:abc123",
  "build_id": "abc123",
  "build_output": "Step 1/5 : FROM python:3.11-slim\n..."
}
```

## Local vs Production

**Local:**
- Pushes to `localhost:5000` registry
- No ECR authentication needed

**Production:**
- Pushes to ECR
- Automatic ECR authentication via boto3

## Why Separate Service?

**Without separate service:**
- ASL would download code to /tmp
- Violates isolation requirement
- Security/compliance issue in production

**With separate service:**
- ASL only makes HTTP call
- Build Service handles all code interaction
- Clean separation of concerns
