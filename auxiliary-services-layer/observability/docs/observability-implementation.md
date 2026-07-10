# ASL Observability Implementation

## Overview

This document describes the complete observability stack for the Auxiliary Service Layer (ASL), implemented in phases from zero-code infrastructure monitoring to application-level instrumentation. All signals (logs, metrics, traces) flow through an OpenTelemetry Collector pipeline into ClickHouse and are visualized in Grafana.

**Current Status**: Phases 0, 1, and 2 are **complete and operational**.

---

## Architecture Diagram

```
┌────────────────────────────────────────────────────────────────────┐
│  Docker Engine (host)                                              │
│                                                                     │
│  canvas-asl ──► stdout/stderr ──► JSON log files                   │
│             └─► HTTP requests ──► OTel SDK ──► OTLP push :4318     │
│             └─► process metrics ──► OTel SDK ──► OTLP push :4318   │
│                                                                     │
│  canvas-postgres ──► stdout/stderr ──► JSON log files              │
│  Docker Engine API ──► container CPU/mem/net/block I/O metrics     │
└────────────────────────┬───────────────────────────────────────────┘
                         │
          ┌──────────────▼───────────────────┐
          │   OTel Collector (:4317/:4318)   │
          │                                  │
          │  Receivers:                      │
          │    • filelog (container logs)    │
          │    • docker_stats (infra)        │
          │    • otlp (app traces/metrics)   │
          │                                  │
          │  Processors:                     │
          │    • resourcedetection           │
          │    • batch (1000 rows / 5s)      │
          │                                  │
          │  Exporters:                      │
          │    • clickhouse (TCP :9000)      │
          └──────────────┬───────────────────┘
                         │
          ┌──────────────▼───────────────────┐
          │   ClickHouse (:9000, :8123)      │
          │   database: otel                 │
          │                                  │
          │   • otel_logs                    │
          │   • otel_metrics_gauge           │
          │   • otel_metrics_sum             │
          │   • otel_traces                  │
          └──────────────┬───────────────────┘
                         │
          ┌──────────────▼───────────────────┐
          │   Grafana (:3000)                │
          │   datasource: ClickHouse         │
          │                                  │
          │   Dashboard: "ASL — Container    │
          │   Observability (Phase 0+1 & 2)" │
          └──────────────────────────────────┘
```

---

## Phase 0+1: Infrastructure Observability (COMPLETE ✅)

### Objective
Establish **zero-code-change** observability pipeline. No modifications to ASL Python source. All signal collection happens externally by attaching to the Docker runtime.

### What Was Implemented

#### 1. Container Metrics via `docker_stats` receiver
Polls Docker Engine API every 10 seconds for per-container resource usage:

| Metric | Table | Unit | Description |
|--------|-------|------|-------------|
| `container.cpu.percent` | `otel_metrics_gauge` | % | CPU utilization |
| `container.memory.usage.total` | `otel_metrics_gauge` | bytes | RSS memory |
| `container.memory.percent` | `otel_metrics_gauge` | % | Memory vs limit |
| `container.blockio.io_service_bytes_recursive` | `otel_metrics_gauge` | bytes | Disk read/write |
| `container.network.io.usage.rx_bytes` | `otel_metrics_sum` | bytes | Network received |
| `container.network.io.usage.tx_bytes` | `otel_metrics_sum` | bytes | Network sent |

**Key config**: OTel Collector mounts `/var/run/docker.sock` and `/var/lib/docker/containers/` as read-only volumes.

#### 2. Container Logs via `filelog` receiver
Tails Docker JSON log files at `/var/lib/docker/containers/*/*.log`. Each container's stdout/stderr is written by Docker in JSON format:
```json
{"log":"INFO: request received\n","stream":"stdout","time":"2026-07-08T14:13:00.000Z"}
```

The filelog receiver:
- Parses the JSON structure
- Extracts `log` field → record `Body` in ClickHouse
- Extracts `stream` field → `LogAttributes['log.iostream']`
- Preserves container ID via `LogAttributes['log.file.path']`

**Limitation**: ASL uses plaintext logging. Log lines are unstructured strings in `Body`. Field-level filtering requires SQL `LIKE` or regex.

#### 3. Grafana Dashboard Panels (Phase 0+1 section)
- **CPU % — per Container**: Time-series chart showing CPU usage for all containers
- **Memory — per Container**: Time-series chart showing memory usage
- **Log Volume — Lines per Minute**: Bar chart of log output rate by stream (stdout/stderr)
- **Recent Log Lines**: Table showing last 200 log entries with timestamp, stream, and body

### Files Changed
- `observability/otel-collector-config.yaml` — configured `docker_stats` and `filelog` receivers
- `observability/docker-compose.yml` — standalone ClickHouse service
- `docker-compose.override.yml` — OTel Collector + Grafana services added to ASL stack
- `observability/grafana/provisioning/datasources/clickhouse.yaml` — ClickHouse datasource
- `observability/grafana/provisioning/dashboards/provider.yaml` — dashboard auto-provisioning
- `observability/grafana/provisioning/dashboards/asl-overview.json` — Phase 0+1 panels

### Scope
**What this covers:**
- Infrastructure-level visibility: is the ASL alive, how much resource is it using
- All containers in the stack monitored (ASL, postgres, clickhouse, grafana)

**What this does NOT cover:**
- Request-level traces (HTTP endpoint latency, error rates) → requires Phase 2
- Structured log fields (tenant IDs, correlation IDs, per-field aggregation) → requires Phase 3
- Custom business metrics (agent creation counts, token usage) → requires Phase 4

---

## Phase 2: Application-Level Instrumentation (COMPLETE ✅)

### Objective
Add **HTTP traces** and **process-level metrics** using the OpenTelemetry Python SDK with **zero code changes** (auto-instrumentation wrapper).

### What Was Implemented

#### 1. OpenTelemetry SDK Dependencies
Added 7 packages to `pyproject.toml`:
```toml
opentelemetry-distro = ">=0.46b0"
opentelemetry-exporter-otlp-proto-http = ">=1.25.0"
opentelemetry-instrumentation-fastapi = ">=0.46b0"
opentelemetry-instrumentation-system-metrics = ">=0.46b0"
opentelemetry-instrumentation-requests = ">=0.46b0"
opentelemetry-instrumentation-httpx = ">=0.46b0"
opentelemetry-instrumentation-logging = ">=0.46b0"
```

#### 2. Auto-Instrumentation Wrapper
Changed `Dockerfile` CMD from:
```dockerfile
uvicorn app.main:app --host 0.0.0.0 --port 8001
```
to:
```dockerfile
opentelemetry-instrument uvicorn app.main:app --host 0.0.0.0 --port 8001
```

The `opentelemetry-instrument` CLI wrapper monkey-patches FastAPI, requests, and httpx at import time. No source code edits needed.

#### 3. OTel SDK Configuration
Added env vars to `docker-compose.override.yml`:
```yaml
OTEL_SERVICE_NAME: canvas-asl
OTEL_EXPORTER_OTLP_ENDPOINT: http://otel-collector:4318
OTEL_EXPORTER_OTLP_PROTOCOL: http/protobuf
OTEL_TRACES_EXPORTER: otlp
OTEL_METRICS_EXPORTER: otlp
OTEL_LOGS_EXPORTER: none  # logs come via filelog — avoids duplicates
OTEL_PYTHON_LOG_CORRELATION: "true"
OTEL_RESOURCE_ATTRIBUTES: service.version=0.2.0,deployment.environment=local
```

#### 4. OTLP Receiver
Added to `otel-collector-config.yaml`:
```yaml
receivers:
  otlp:
    protocols:
      grpc:
        endpoint: 0.0.0.0:4317
      http:
        endpoint: 0.0.0.0:4318

service:
  pipelines:
    traces:
      receivers: [otlp]
      processors: [resourcedetection, batch]
      exporters: [clickhouse]
    metrics:
      receivers: [docker_stats, otlp]  # merged pipeline
      processors: [resourcedetection, batch]
      exporters: [clickhouse]
```

### What You Get

#### HTTP Traces (`otel_traces` table)
Every FastAPI request generates a **server span** with:
- `TraceId` — unique ID for the entire request (can span multiple services)
- `SpanId` — unique ID for this operation
- `ParentSpanId` — links child spans (e.g., outbound call to Keycloak)
- `SpanName` — HTTP endpoint (e.g., `GET /v1/health`)
- `SpanKind` — `SERVER` for inbound, `CLIENT` for outbound
- `Duration` — nanoseconds (divide by 1e6 for milliseconds)
- `SpanAttributes` — map with `http.method`, `http.status_code`, `http.route`, etc.

**Distributed tracing**: If the ASL calls Keycloak or Integration Hub, those become child spans under the same `TraceId`. When those services are instrumented, you get end-to-end request flow across multiple services.

#### Process Metrics (`otel_metrics_gauge` table)
- `process.cpu.utilization` — CPU usage from the Python process perspective (vs container-level from docker_stats)
- `process.runtime.cpython.cpu.utilization` — CPython-specific CPU metric
- **Optional** (requires `OTEL_PYTHON_SYSTEM_METRICS_CONFIG` env var):
  - `process.runtime.cpython.memory` — RSS, heap
  - `process.runtime.cpython.gc_count` — garbage collection stats
  - `process.runtime.cpython.thread_count`

#### Grafana Dashboard Panels (Phase 2 section)
- **HTTP Request Rate — per Endpoint**: Bar chart showing requests/min grouped by endpoint
- **HTTP Latency P95 — per Endpoint**: Line chart showing 95th percentile response time
- **Process CPU — SDK view**: Line chart comparing `process.cpu.utilization` and `process.runtime.cpython.cpu.utilization`
- **Recent HTTP Requests**: Table with timestamp, endpoint, method, status, duration
- **Trace Waterfall**: Interactive flame chart panel (`type: "traces"`) showing parent/child span hierarchy for distributed traces

### Files Changed
- `pyproject.toml` — added OTel SDK packages
- `Dockerfile` — changed CMD to use `opentelemetry-instrument` wrapper
- `docker-compose.override.yml` — added `OTEL_*` env vars
- `observability/otel-collector-config.yaml` — added `otlp` receiver and updated pipelines
- `observability/grafana/provisioning/dashboards/asl-overview.json` — added Phase 2 + Trace Explorer panels

### Scope
**What this covers:**
- Per-endpoint HTTP request rate and latency
- Distributed traces showing full request path (including outbound calls to Keycloak, IH)
- Process-level CPU/memory (Python interpreter view)
- Trace waterfall visualization in Grafana

**What this does NOT cover:**
- Structured log fields (still plaintext) → Phase 3
- Custom business metrics (agent counts, token usage) → Phase 4

---

## Phase 3: Structured Logging (PLANNED 🔜)

### Objective
Replace plaintext logs with **JSON-structured logs** so individual log fields are queryable in ClickHouse.

### Current Problem
Logs currently land in `otel_logs.Body` as unstructured strings:
```
2026-07-08 14:13:00 [INFO] app.main: request received
```

You cannot query "show me all logs where `status_code=500`" because `status_code` isn't a separate field.

### Proposed Solution
Switch to **JSON logging** using `structlog` or `python-json-logger`:

**Before (current)**:
```python
import logging
logging.basicConfig(level=logging.INFO)
logger = logging.getLogger(__name__)
logger.info("request received")
```

**After (Phase 3)**:
```python
import structlog
logger = structlog.get_logger()
logger.info("request_received",
    endpoint="/v1/health",
    method="GET",
    status_code=200,
    duration_ms=3.2,
    user_id="abc-123",
    trace_id="00000000000000000000000000000001"
)
```

**Output** (stdout):
```json
{"timestamp":"2026-07-08T14:13:00.123Z","level":"info","event":"request_received","endpoint":"/v1/health","method":"GET","status_code":200,"duration_ms":3.2,"user_id":"abc-123","trace_id":"00000000000000000000000000000001"}
```

The OTel Collector `filelog` receiver already has a JSON parser configured. It will automatically extract each field into `LogAttributes` in ClickHouse.

### Grafana Queries (enabled by this phase)
```sql
-- Find all 500 errors in the last hour
SELECT Timestamp, LogAttributes['endpoint'], Body
FROM otel.otel_logs
WHERE LogAttributes['status_code'] = '500'
  AND Timestamp > now() - INTERVAL 1 HOUR

-- Group error counts by endpoint
SELECT LogAttributes['endpoint'], count() AS error_count
FROM otel.otel_logs
WHERE LogAttributes['level'] = 'error'
GROUP BY LogAttributes['endpoint']
ORDER BY error_count DESC

-- Find all logs for a specific trace_id (request correlation)
SELECT Timestamp, LogAttributes['event'], Body
FROM otel.otel_logs
WHERE LogAttributes['trace_id'] = '00000000000000000000000000000001'
ORDER BY Timestamp
```

### Implementation Steps
1. Add `structlog` to `pyproject.toml` dependencies
2. Configure structlog in `app/main.py` startup:
   ```python
   import structlog
   structlog.configure(
       processors=[
           structlog.stdlib.add_log_level,
           structlog.stdlib.add_logger_name,
           structlog.processors.TimeStamper(fmt="iso"),
           structlog.processors.JSONRenderer()
       ],
       wrapper_class=structlog.stdlib.BoundLogger,
       logger_factory=structlog.stdlib.LoggerFactory(),
   )
   ```
3. Update all `logger.info()` / `logger.error()` calls to use key=value pairs
4. (Optional) Add trace context injection: `structlog.processors.CallsiteParameterAdder()`

### Estimated Effort
**1-2 hours** — mostly find-replace of log calls.

### Files to Change
- `pyproject.toml` — add `structlog`
- `app/main.py` — configure structlog
- `app/**/*.py` — update logger calls (can be incremental)

---

## Phase 4: Custom Business Metrics (PLANNED 🔜)

### Objective
Track **business-specific metrics** using explicit OpenTelemetry SDK instrumentation.

### Current Gap
Right now you have *generic* metrics (CPU, memory, HTTP rate). But you probably care about:
- How many **agents** are being created per minute?
- What's the **token usage** per user or per agent?
- How many **jobs are queued** in the deploy service?
- What's the **success/failure rate** of S3 uploads?

### Proposed Solution
Add **explicit metrics** using the OTel Metrics API:

```python
from opentelemetry import metrics
from opentelemetry.sdk.metrics import MeterProvider

meter = metrics.get_meter(__name__)

# Counter — always increasing (total count)
agent_creation_counter = meter.create_counter(
    "asl.agents.created",
    description="Total agents created",
    unit="1"
)

# Gauge — current value (point-in-time)
queue_depth_gauge = meter.create_observable_gauge(
    "asl.deploy_queue.depth",
    callbacks=[lambda: get_current_queue_depth()],
    description="Number of pending deploy jobs",
    unit="1"
)

# Histogram — distribution of values
token_usage_histogram = meter.create_histogram(
    "asl.tokens.used",
    description="Token usage per request",
    unit="tokens"
)

# In your business logic:
agent_creation_counter.add(1, {
    "user_id": user_id,
    "agent_type": "adaptive"
})

token_usage_histogram.record(1523, {
    "model": "gpt-4",
    "user_id": user_id
})
```

These metrics automatically flow through the existing `otlp` receiver → ClickHouse pipeline. They appear in:
- Counters → `otel_metrics_sum`
- Gauges → `otel_metrics_gauge`
- Histograms → `otel_metrics_histogram`

### Example Dashboard Panels
- **Agents Created — Rate**: Line chart showing agent creation rate over time, grouped by `agent_type`
- **Token Usage P95**: 95th percentile tokens per request, grouped by `model`
- **Deploy Queue Depth**: Live gauge showing backlog in the deploy service
- **S3 Upload Success Rate**: Percentage of successful uploads over time

### Implementation Steps
1. Initialize OTel `MeterProvider` in `app/main.py` startup (if not already done by `opentelemetry-instrument`)
2. Create metric instruments (counters, gauges, histograms) at module level
3. Add `.add()` / `.record()` calls at key business events:
   - Agent creation endpoint → increment counter
   - Token consumption → record histogram
   - Deploy job enqueue → update gauge
   - S3 upload completion → increment counter with `status=success/failure` attribute

### Estimated Effort
**2-4 hours** — depends on how many metrics you want to add.

### Files to Change
- `app/main.py` — initialize MeterProvider
- `app/**/*.py` — add metric instruments and recording calls at business logic points

---

## Phase 5+: Future Enhancements (IDEAS 💡)

### Alerting
- **ClickHouse MaterializedViews** + webhooks: fire Slack/PagerDuty alerts when error rate > 5% for 5 minutes
- **Grafana Alerting**: configure alert rules on dashboard panels (CPU > 80%, latency P95 > 1s)

### Sampling
- If trace volume gets high, sample 10% of success traces but keep 100% of errors
- Configure in OTel Collector with `probabilistic_sampler` processor

### Multi-Service Tracing
- Instrument Integration Hub with the same OTel SDK setup
- Traces will automatically span both services (same `TraceId` propagates via HTTP headers)
- See full request path: Extension → ASL → IH → external API

### Cost Attribution
- Tag every span with `user_id` and `tenant_id`
- Query ClickHouse for "how much CPU/memory/tokens did tenant X consume this month?"
- Chargeback or usage analytics

### Long-Term Data Retention
- Current `ttl: 72h` auto-expires data after 3 days (keeps experiment DB small)
- For production: increase TTL or disable entirely, add ClickHouse disk tier policies
- Archive old data to S3 via ClickHouse S3 engine

---

## Current Operational State

### Running Services
```bash
# Standalone ClickHouse (port 9000, 8123)
docker compose -f observability/docker-compose.yml up -d

# ASL + OTel Collector + Grafana
docker compose up -d
```

### Accessing Components
- **Grafana**: http://localhost:3000 (admin / admin)
  - Dashboard: "ASL — Container Observability (Phase 0+1 & 2)"
- **ClickHouse SQL UI**: http://localhost:8123/play
- **OTel Collector health**: `curl http://localhost:4318/` (should return HTTP 200)

### Key ClickHouse Tables
```sql
-- Logs (container stdout/stderr)
SELECT Timestamp, Body, LogAttributes
FROM otel.otel_logs
ORDER BY Timestamp DESC LIMIT 10;

-- Infrastructure metrics (docker_stats)
SELECT TimeUnix, MetricName, Attributes['container.name'], Value
FROM otel.otel_metrics_gauge
WHERE MetricName LIKE 'container.%'
ORDER BY TimeUnix DESC LIMIT 10;

-- Process metrics (OTel SDK)
SELECT TimeUnix, MetricName, Value
FROM otel.otel_metrics_gauge
WHERE MetricName LIKE 'process.%'
ORDER BY TimeUnix DESC LIMIT 10;

-- HTTP traces (OTel SDK)
SELECT Timestamp, TraceId, SpanName, Duration/1e6 AS duration_ms
FROM otel.otel_traces
ORDER BY Timestamp DESC LIMIT 10;
```

---

## Next Steps

**Immediate**: Choose Phase 3 (structured logging) or Phase 4 (business metrics) based on current pain:
- **Pain**: Grep'ing logs manually to find errors → **Start Phase 3**
- **Pain**: Want to track agent creation rate or token usage → **Start Phase 4**

**Both phases are independent** — you can implement them in any order or in parallel.
