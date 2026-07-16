# HyperDX Implementation Details

Local, self-hosted observability stack for ASL, IH, and EM services. No SaaS accounts. All data stays on the local machine.

---

## Architecture Overview

HyperDX replaces the earlier SigNoz + Grafana visualization layers while keeping the same external ClickHouse instance as the storage engine. The key shift: instead of SigNoz's custom exporters writing directly to ClickHouse, a **ClickStack OTel collector** (HyperDX's custom collector distribution) acts as the central ingestion point. Each service's per-service collector forwards OTLP to it.

---

## Components

| Container | Image | Role |
|---|---|---|
| `canvas-clickhouse` | `clickhouse/clickhouse-server:26.5-alpine` | Storage engine for all OTel data — traces, logs |
| `hdx-app` | `docker.hyperdx.io/hyperdx/hyperdx:2` | HyperDX UI (Next.js), API (Node.js), and OpAMP server |
| `hdx-otel-collector` | `docker.clickhouse.com/clickhouse/clickstack-otel-collector:2` | Central OTLP receiver; writes to ClickHouse |
| `hdx-mongodb` | `mongo:5.0.32-focal` | HyperDX app state: users, teams, API keys, dashboards, alerts |
| `canvas-otel-collector` | `otel/opentelemetry-collector-contrib:0.110.0` | ASL per-service collector sidecar |
| `ih-otel-collector` | `otel/opentelemetry-collector-contrib:0.110.0` | IH per-service collector sidecar |
| `em_otel_collector` | `otel/opentelemetry-collector-contrib:0.110.0` | EM per-service collector sidecar |

---

## Port Reference

| Host Port | Container Port | Service | Purpose |
|---|---|---|---|
| `8123` | `8123` | `canvas-clickhouse` | HTTP interface — SQL UI at `/play` |
| `9000` | `9000` | `canvas-clickhouse` | Native TCP — OTel collectors write here |
| `14317` | `4317` | `hdx-otel-collector` | OTLP gRPC receiver (per-service collectors forward here) |
| `14318` | `4318` | `hdx-otel-collector` | OTLP HTTP receiver |
| `13133` | `13133` | `hdx-otel-collector` | Health check endpoint |
| `3301` | `3301` | `hdx-app` | HyperDX UI (browser) |
| `8086` | `8086` | `hdx-app` | HyperDX API backend |
| `4320` | `4320` | `hdx-app` | OpAMP server (internal, not exposed to host) |

> **Why 14317 and not 4317?** Port `4317` has no conflict but `24317` (used in the SigNoz era) is permanently occupied by Colima's SSH multiplexer on this machine. `14317` was chosen as a clean alternative.

---

## Architecture Diagram

```mermaid
flowchart TD
    subgraph ASL["ASL Docker Network (asl-network)"]
        ASL_APP["canvas-asl\nPython app\nOTEL_TRACES_EXPORTER=otlp"]
        ASL_OC["canvas-otel-collector\notelcol-contrib:0.110.0\nfilelog + otlp receivers"]
        ASL_APP -->|"OTLP HTTP\nhttp://otel-collector:4318"| ASL_OC
    end

    subgraph IH["IH Docker Network"]
        IH_APP["journey-builder-api\nPython app\nOTEL_TRACES_EXPORTER=otlp"]
        IH_OC["ih-otel-collector\notelcol-contrib:0.110.0"]
        IH_APP -->|"OTLP HTTP\nhttp://ih-otel-collector:4318"| IH_OC
    end

    subgraph EM["EM Docker Network"]
        EM_APP["enterprise-memory app\nPython app\nOTEL_TRACES_EXPORTER=otlp"]
        EM_OC["em_otel_collector\notelcol-contrib:0.110.0"]
        EM_APP -->|"OTLP HTTP\nhttp://otel-collector:4318"| EM_OC
    end

    subgraph HDX["HyperDX Stack (hdx-network)"]
        HDX_OC["hdx-otel-collector\nClickStack custom collector\nport 14317 (gRPC)"]
        HDX_APP["hdx-app\nUI :3301 | API :8086\nOpAMP server :4320"]
        HDX_MONGO["hdx-mongodb\nMongoDB\nStores: users, teams,\nAPI keys, dashboards"]

        HDX_OC -->|"OpAMP — receives\npipeline config + auth key"| HDX_APP
        HDX_APP -->|"reads users/\nAPI keys"| HDX_MONGO
    end

    subgraph STORE["Observability Storage"]
        CH["canvas-clickhouse\nClickHouse 26.5\ndefault.otel_traces\ndefault.otel_logs"]
    end

    ASL_OC -->|"OTLP gRPC\nhost.docker.internal:14317\nAuthorization: <api-key>"| HDX_OC
    IH_OC -->|"OTLP gRPC\nhost.docker.internal:14317\nAuthorization: <api-key>"| HDX_OC
    EM_OC -->|"OTLP gRPC\nhost.docker.internal:14317\nAuthorization: <api-key>"| HDX_OC

    HDX_OC -->|"INSERT spans/logs\ntcp://host.docker.internal:9000"| CH
    HDX_APP -->|"SELECT queries\nhttp://host.docker.internal:8123"| CH

    BROWSER["Browser\nlocalhost:3301"] -->|"HTTP"| HDX_APP

    style CH fill:#2d2d4a,color:#fff
    style HDX_OC fill:#1a3a2a,color:#fff
    style HDX_APP fill:#1a2a3a,color:#fff
    style HDX_MONGO fill:#3a2a1a,color:#fff
```

---

## Data Flow

### Trace ingestion path
```
Service app (Python, auto-instrumented)
  → OTLP HTTP → per-service otelcol-contrib
  → OTLP gRPC + Authorization header → hdx-otel-collector (ClickStack)
  → INSERT → canvas-clickhouse: default.otel_traces
```

### Log ingestion path
```
canvas-otel-collector filelog receiver
  reads /var/lib/docker/containers/*/*.log (all container stdout/stderr)
  → OTLP gRPC + Authorization header → hdx-otel-collector
  → INSERT → canvas-clickhouse: default.otel_logs
```

### Query path (HyperDX UI)
```
Browser → hdx-app:3301
  → /clickhouse-proxy endpoint (parametrized SELECT)
  → canvas-clickhouse:8123 (HTTP interface)
  → results rendered in UI
```

---

## ClickHouse Schema

Tables created automatically by `hdx-otel-collector` on first data ingestion (`HYPERDX_OTEL_EXPORTER_CREATE_LEGACY_SCHEMA: true`). All use plain `MergeTree` — no ZooKeeper required.

| Table | Engine | Contents |
|---|---|---|
| `default.otel_traces` | MergeTree | One row per span — TraceId, SpanId, ServiceName, Duration, StatusCode, attributes |
| `default.otel_logs` | MergeTree | One row per log line — Timestamp, Body, ServiceName, attributes |
| `default.otel_traces_trace_id_ts` | MergeTree | Index table for fast trace ID lookups |
| `default.otel_traces_trace_id_ts_mv` | MaterializedView | Keeps index table current on every INSERT |
| `default.otel_metrics_*` | MergeTree | Metric tables (gauge, sum, histogram, etc.) — populated if metrics pipeline added |
| `default.hyperdx_sessions` | MergeTree | Browser session replay data (unused in this setup) |

> ClickHouse version matters: `26.5-alpine` is required. Earlier versions (tested: `24.1.5`) do not support the `{param:Identifier}` parametrized query syntax HyperDX's query engine uses.

---

## OpAMP — How the Collector Gets Configured

**OpAMP (Open Agent Management Protocol)** is a protocol for remotely managing OTel collector agents. It turns `hdx-otel-collector` from a standalone process into a managed agent — `hdx-app` owns the config and pushes it dynamically.

**Contrast with standard `otelcol-contrib`** (what ASL/IH/EM use):
- Standard: you write a YAML file, mount it, collector reads it on startup. Config change = edit file + restart.
- ClickStack: collector starts, connects to `hdx-app:4320`, receives its full config over the wire, hot-reloads on any change — no restart, no file editing.

**Why HyperDX uses OpAMP:**

1. **Auth key delivery.** The ingestion API key is generated at runtime in MongoDB when you create your account — it can't be baked into a static file. OpAMP is how `hdx-app` tells the collector which key to accept on port 14317.
2. **UI-driven reconfiguration.** Sampling rules, new pipelines, routing changes — HyperDX can push these to the collector from the UI without you touching any file.
3. **Fleet management.** In multi-collector deployments, `hdx-app` is the single source of truth for all collectors. One config update propagates to every connected agent.

**The tradeoff:** the collector has no useful config until OpAMP delivers one. If `hdx-app` is slow to start, the collector sits idle — port 14317 is bound but no pipelines are running. This is why during setup we saw 401s even before using the wrong API key: the OTLP auth middleware hadn't been configured yet because OpAMP hadn't delivered the config.

**Startup sequence inside the container:**
1. Supervisor process starts, connects to `http://app:4320`
2. `hdx-app` pushes full collector config (pipelines, ClickHouse DSN, auth middleware with ingestion key)
3. Supervisor spawns the actual OTel collector child process with that config
4. OTLP receiver on port 4317 starts accepting spans — rejecting any without a valid `Authorization` header

The ingestion API key lives in MongoDB (`hyperdx.teams.apiKey`), generated on first account creation. It is **not** the `HYPERDX_API_KEY` compose env var (that is a bootstrap seed). Retrieve the real key from **Team Settings → API & Agents** in the UI and set it in every per-service `otel-collector-config.yaml` as:
```yaml
headers:
  Authorization: "<key>"
```

---

## Configuration Files

| File | Purpose |
|---|---|
| `observability/docker-compose.yml` | ClickHouse standalone (no ZooKeeper) |
| `observability/hyperdx-docker-compose.yml` | HyperDX stack: app, collector, MongoDB |
| `observability/otel-collector-config.yaml` | ASL per-service collector: filelog + OTLP → hdx-otel-collector |
| `docker-compose.override.yml` (ASL root) | ASL app OTel env vars + canvas-otel-collector service definition |
| `312826_Integration-Hub/otel-collector-config.yaml` | IH per-service collector config |
| `312826_Enterprise-Memory/otel-collector-config.yaml` | EM per-service collector config |

---

## Startup Sequence

```bash
# 1. Start ClickHouse
docker-compose -f observability/docker-compose.yml up -d

# 2. Start HyperDX stack (MongoDB → hdx-app → hdx-otel-collector)
docker-compose -f observability/hyperdx-docker-compose.yml up -d

# 3. Start ASL (starts canvas-otel-collector sidecar automatically)
docker-compose up --build

# 4. Start IH and EM in their respective directories
docker-compose up -d
```

First visit to `http://localhost:3301`: create an account. Copy the ingestion API key from **Team Settings → API & Agents** and set it as the `Authorization` header in all three `otel-collector-config.yaml` files, then restart the per-service collectors.

---

## Known Quirks

| Quirk | Detail |
|---|---|
| `hdx-app` shows as `(unhealthy)` | Built-in Docker HEALTHCHECK hardcodes `localhost:8000` but we run API on `8086`. App functions correctly — healthcheck is cosmetic. |
| Colima SSH mux on port 24317 | Colima forwards Docker ports via SSH tunnels. Port 24317 is permanently occupied. Use 14317 instead. |
| Metrics pipeline disabled (for app services) | ClickStack collector's OTLP gRPC receiver has no `MetricsService` handler — pushes from per-service collectors return `rpc error: code = Unimplemented`. All three service collectors have `OTEL_METRICS_EXPORTER=none` to stop the failing attempts. The `otel_metrics_*` tables are NOT empty — they contain the ClickStack collector's own internal self-telemetry (spans processed, batch sizes, export latency, etc.) written directly to ClickHouse via a separate path configured by OpAMP. Application-level metrics from ASL/IH/EM are not present. |
| API key not in compose env | The `HYPERDX_API_KEY` compose env is a bootstrap key. The real ingestion key is MongoDB-generated on first account creation. If volumes are wiped, a new key is generated and all collector configs must be updated. |
| `host.docker.internal` is Mac/Windows only | Works with Docker Desktop and Colima. Will not resolve on Linux production servers — service DNS names or a shared Docker network needed. |
