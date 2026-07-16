# HyperDX Implementation Details

Local, self-hosted observability stack for ASL, IH, and EM services. No SaaS accounts. All data stays on the local machine.

---

## Architecture Overview

HyperDX replaces the earlier SigNoz + Grafana visualization layers while keeping the same external ClickHouse instance as the storage engine. Signals are split across two paths:

- **Traces + Logs** → per-service `otelcol-contrib` → ClickStack OTel collector (`hdx-otel-collector`) → ClickHouse. ClickStack owns these table schemas and requires an `Authorization` header on every OTLP request.
- **Metrics** → per-service `otelcol-contrib` → ClickHouse directly via the `clickhouse` exporter (native TCP port 9000). ClickStack's OTLP gRPC receiver has no `MetricsService` handler, so metrics bypass it entirely.

---

## Components

| Container | Image | Role |
|---|---|---|
| `canvas-clickhouse` | `clickhouse/clickhouse-server:26.5-alpine` | Storage engine for all OTel data — traces, logs, metrics |
| `hdx-app` | `docker.hyperdx.io/hyperdx/hyperdx:2` | HyperDX UI (Next.js), API (Node.js), and OpAMP server |
| `hdx-otel-collector` | `docker.clickhouse.com/clickhouse/clickstack-otel-collector:2` | Central OTLP receiver for traces + logs; configured via OpAMP |
| `hdx-mongodb` | `mongo:5.0.32-focal` | HyperDX app state: users, teams, API keys, dashboards, alerts |
| `canvas-otel-collector` | `otel/opentelemetry-collector-contrib:0.110.0` | ASL sidecar — traces/logs via OTLP → ClickStack; metrics via `clickhouse` exporter → ClickHouse directly |
| `ih-otel-collector` | `otel/opentelemetry-collector-contrib:0.110.0` | IH sidecar — same split as ASL |
| `em_otel_collector` | `otel/opentelemetry-collector-contrib:0.110.0` | EM sidecar — same split as ASL (upgraded from 0.103.0 to support `compress: lz4`) |

---

## Port Reference

| Host Port | Container Port | Service | Purpose |
|---|---|---|---|
| `8123` | `8123` | `canvas-clickhouse` | HTTP interface — SQL UI at `/play` |
| `9000` | `9000` | `canvas-clickhouse` | Native TCP — per-service collectors write metrics here directly; ClickStack writes traces/logs here |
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

    subgraph IH_NET["IH Docker Network"]
        IH_APP["journey-builder-api\nPython app"]
        IH_OC["ih-otel-collector\notelcol-contrib"]
        IH_APP -->|"OTLP HTTP :4318"| IH_OC
    end

    subgraph EM_NET["EM Docker Network"]
        EM_APP["enterprise-memory\nPython app"]
        EM_OC["em_otel_collector\notelcol-contrib"]
        EM_APP -->|"OTLP gRPC :4317"| EM_OC
    end

    subgraph HDX_NET["HyperDX Stack"]
        direction TB
        HDX_MONGO["hdx-mongodb\nAPI key source of truth"]
        HDX_APP["hdx-app\nUI :3301 | API :8086 | OpAMP :4320"]
        HDX_OC["hdx-otel-collector  ←  ClickStack\nAuth enforcement point\nOTLP gRPC :14317"]

        HDX_MONGO -->|"reads API key at startup"| HDX_APP
        HDX_APP   -->|"OpAMP: push pipeline config\n+ auth key to enforce"| HDX_OC
    end

    CH[("ClickHouse 26.5\n─────────────────────\ndefault.otel_traces\ndefault.otel_logs\ndefault.otel_metrics_*")]

    BROWSER["Browser  localhost:3301"]

    %% Traces + logs → ClickStack (auth enforced) → CH
    IH_OC -->|"OTLP gRPC + Authorization header\nhost.docker.internal:14317"| HDX_OC
    EM_OC -->|"OTLP gRPC + Authorization header\nhost.docker.internal:14317"| HDX_OC
    HDX_OC -->|"auth validated ✓\nINSERT traces + logs  :9000"| CH

    %% Metrics → CH directly (bypasses ClickStack)
    IH_OC -.->|"clickhouse exporter\nINSERT metrics  :9000  no auth"| CH
    EM_OC -.->|"clickhouse exporter\nINSERT metrics  :9000  no auth"| CH

    %% Query path — only egress from CH
    BROWSER -->|"HTTP :3301"| HDX_APP
    HDX_APP -->|"SELECT  HTTP :8123"| CH
    CH      -->|"query results"| HDX_APP
    HDX_APP -->|"rendered UI"| BROWSER

    style CH        fill:#2d2d4a,color:#fff
    style HDX_OC    fill:#1a3a2a,color:#fff
    style HDX_APP   fill:#1a2a3a,color:#fff
    style HDX_MONGO fill:#3a2a1a,color:#fff
    style BROWSER   fill:#1a1a3a,color:#fff
```

---

## Why a Central Collector is Required

Per-service collectors cannot write traces and logs directly to ClickHouse in either SigNoz or HyperDX. Here's why:

### 1. Schema ownership

Both SigNoz and HyperDX ship a central collector that creates a schema the UI is tightly coupled to:

| Platform | What the central collector creates that a standard collector does not |
|---|---|
| **SigNoz** | `signoz_traces`, `signoz_logs`, `signoz_metrics` — entirely custom table names and column layouts. Only SigNoz's custom collector knows how to write to them. |
| **HyperDX** | `otel_traces_trace_id_ts` + `otel_traces_trace_id_ts_mv` — an index table and MaterializedView for fast trace ID lookups. HyperDX's waterfall/trace view depends on these. If you bypass ClickStack, the standard `clickhouse` exporter creates the base table but not these structures — trace lookup queries break. |

The standard `otelcol-contrib` `clickhouse` exporter only creates `otel_traces`, `otel_logs`, and `otel_metrics_*`. That's sufficient for Grafana (which queries via raw SQL and doesn't care about specific indexes), but not for SigNoz or HyperDX whose UIs expect exact column types, naming, and index structures.

### 2. Auth enforcement (HyperDX only)

The central ClickStack collector is the only place where the API key can be enforced. ClickHouse in our setup has no password — it would accept writes from anyone. Without the central collector as a gateway, there is no auth layer.

### 3. Centralized pipeline control

Sampling rules, filtering, enrichment, and routing are configured once at the central collector rather than duplicated across every per-service config. In HyperDX this is taken further — the pipeline is delivered dynamically via OpAMP, meaning you can change it from the UI without touching any file or restarting any per-service collector.

### Why metrics CAN bypass the central collector

Metrics are the exception because:
- `otel_metrics_*` tables use a standard schema that both ClickStack and `otelcol-contrib`'s `clickhouse` exporter write to identically — no custom indexes, no UI-specific column requirements
- HyperDX's UI does not visualize metrics at all (chart builder is hardcoded to Traces/Logs/Sessions), so there is no coupling between the metrics schema and any UI query
- ClickStack's OTLP gRPC receiver has no `MetricsService` handler anyway — there is no other option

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

### Metrics ingestion path
```
Service app (Python, auto-instrumented, OTEL_METRICS_EXPORTER=otlp)
  → OTLP → per-service otelcol-contrib (metrics pipeline)
  → clickhouse exporter → canvas-clickhouse:9000 (native TCP)
  → INSERT → default.otel_metrics_gauge / otel_metrics_sum / otel_metrics_histogram
```
Note: metrics bypass hdx-otel-collector entirely — ClickStack has no OTLP MetricsService handler.
The `otel_metrics_*` tables also contain ClickStack's own internal self-telemetry (collector health metrics).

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
| `default.otel_metrics_gauge` | MergeTree | Gauge metrics from all three services + ClickStack self-telemetry |
| `default.otel_metrics_sum` | MergeTree | Counter/sum metrics (request counts, bytes sent, etc.) |
| `default.otel_metrics_histogram` | MergeTree | Histogram metrics (latency distributions, etc.) |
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
| Metrics bypass ClickStack | ClickStack's OTLP gRPC receiver has no `MetricsService` handler — pushing metrics to port 14317 returns `rpc error: code = Unimplemented`. Resolved by adding a `clickhouse` exporter to each per-service `otelcol-contrib` that writes metrics directly to ClickHouse (port 9000, native TCP) without going through ClickStack. `create_schema: false` is set to avoid schema conflicts with ClickStack's pre-created tables. |
| EM collector version pinned to 0.110.0 | EM originally ran `otelcol-contrib:0.103.0`. The `compress: lz4` field in the `clickhouse` exporter config is not recognised in 0.103.0, causing the collector to fail startup. Upgraded to `0.110.0` to match IH and ASL. |
| No metrics visualization in HyperDX | Chart Explorer and Dashboard builder only support Traces / Logs / Sessions as data sources. The SQL input is a `WHERE` filter on `otel_traces` — it cannot target `otel_metrics_*` tables. Metrics are queryable via `localhost:8123/play` but not renderable in the HyperDX UI. A dedicated tool (e.g. Grafana + ClickHouse plugin) is required for metrics dashboards. |
| API key not in compose env | The `HYPERDX_API_KEY` compose env is a bootstrap key. The real ingestion key is MongoDB-generated on first account creation. If volumes are wiped, a new key is generated and all collector configs must be updated. |
| `host.docker.internal` is Mac/Windows only | Works with Docker Desktop and Colima. Will not resolve on Linux production servers — service DNS names or a shared Docker network needed. |
