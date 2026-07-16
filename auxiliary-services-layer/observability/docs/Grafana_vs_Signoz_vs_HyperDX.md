# Grafana vs SigNoz vs HyperDX — Observability Stack Comparison

Three iterations of the observability stack on this project. Each lives on a separate branch.

| Platform | Branch | Commit |
|---|---|---|
| **Grafana** | `feat/RIAI-4321-ClickhouseSpike` | `90c6e12` |
| **SigNoz** | `feat/RIAI-4321-ClickhouseSpike` | latest |
| **HyperDX** | `feat/RIAI-1111-HyperDxClickhouse` | latest |

---

## 1. ClickHouse Container (`observability/docker-compose.yml`)

| Aspect | Grafana | SigNoz | HyperDX |
|---|---|---|---|
| Image | `clickhouse-server:24.8` | `clickhouse-server:24.1.5-alpine` | `clickhouse-server:26.5-alpine` |
| Default database | `CLICKHOUSE_DB: otel` | `CLICKHOUSE_DB: default` | `CLICKHOUSE_DB: default` |
| Zookeeper dependency | None | `depends_on: zookeeper-1` | None — ZK removed |
| Port 9009 (interserver) | Not exposed | Exposed | Not exposed |
| Config mount | None | `clickhouse-external-config.xml` (ZK + cluster config) | None |
| Healthcheck host | `localhost` | `127.0.0.1` | `127.0.0.1` |
| Why version changed | — | Pinned to 24.1.5 for SigNoz compatibility | 26.5 required — earlier versions lack `{param:Identifier}` parametrized query syntax HyperDX uses |

---

## 2. Zookeeper (`observability/docker-compose.yml`)

| Aspect | Grafana | SigNoz | HyperDX |
|---|---|---|---|
| Zookeeper container | Does not exist | `zookeeper:3.7` on port 2181 | Does not exist — removed |
| Why present/absent | Not needed — MergeTree has no replication coordination | SigNoz schema uses `ReplicatedMergeTree + ON CLUSTER`, requiring ZK for DDL task queue | HyperDX uses plain `MergeTree` — no replication, no ZK |

---

## 3. ClickHouse Config File (`signoz/clickhouse-external-config.xml`)

| Aspect | Grafana | SigNoz | HyperDX |
|---|---|---|---|
| File exists | No | Yes | No — deleted |
| Purpose | N/A | Zookeeper address, `cluster` topology, `{shard}/{replica}` macros, DDL task queue path | N/A |

---

## 4. OTel Collector Exporter (`otel-collector-config.yaml`)

| Aspect | Grafana | SigNoz | HyperDX |
|---|---|---|---|
| Exporter type | `clickhouse` (standard `otelcol-contrib`) | `otlp` → SigNoz collector | `otlp` → HyperDX ClickStack collector |
| Writes to ClickHouse | Directly | No — SigNoz collector handles it | No — ClickStack collector handles it |
| Auth required | None | None | Yes — `Authorization: <ingestion-key>` header on every OTLP request |
| Target port | `host.docker.internal:9000` (CH native) | `host.docker.internal:24317` (SigNoz collector) | `host.docker.internal:14317` (HyperDX collector) |
| `create_schema` | `true` — auto-creates tables | Removed — schema migrator owns creation | N/A — ClickStack collector creates tables on first data |
| Table names | `otel_logs`, `otel_traces`, `otel_metrics` | `signoz_logs`, `signoz_traces`, `signoz_metrics` | `otel_logs`, `otel_traces` (back to Grafana-era naming) |
| Table engine | Plain `MergeTree` | `ReplicatedMergeTree` | Plain `MergeTree` |
| Metrics pipeline | Enabled (`clickhouse` exporter, direct write) | Separate collector | Enabled — bypasses ClickStack. Each per-service `otelcol-contrib` has a `clickhouse` exporter writing directly to `otel_metrics_*` tables via port 9000. ClickStack still cannot receive metrics via OTLP, but app-level metrics now reach ClickHouse via the direct path. |

---

## 5. Central Visualization Stack

### Grafana (separate service in `docker-compose.override.yml`)

| Service | Role |
|---|---|
| `canvas-grafana` | UI on `:3000` — reads from ClickHouse via `grafana-clickhouse-datasource` plugin using raw SQL |

### SigNoz (`signoz-docker-compose.yml` — deleted on HyperDX branch)

| Service | Role |
|---|---|
| `schema-migrator` | One-shot — creates ~40 tables across 3 databases on first run via `ReplicatedMergeTree + ON CLUSTER`, then exits |
| `signoz-otel-collector` | Receives OTLP on `:24317/:24318`, writes traces + logs using SigNoz custom exporters |
| `signoz-otel-collector-metrics` | Separate metrics collector |
| `query-service` | Reads ClickHouse, serves SigNoz API on `:8080` |
| `frontend` | SigNoz UI on `:3301` |
| `alertmanager` | Alert routing |

### HyperDX (`observability/hyperdx-docker-compose.yml` — new on HyperDX branch)

| Service | Role |
|---|---|
| `hdx-otel-collector` | ClickStack custom collector — receives OTLP on `:14317/:14318`, writes to ClickHouse. Configured dynamically via OpAMP (no static YAML) |
| `hdx-app` | HyperDX UI on `:3301`, API on `:8086`, OpAMP server on `:4320` (internal) |
| `hdx-mongodb` | Stores HyperDX app state — users, teams, ingestion API keys, dashboards, alerts. No equivalent in Grafana or SigNoz |

---

## 6. Schema Ownership

| Aspect | Grafana | SigNoz | HyperDX |
|---|---|---|---|
| Who creates tables | `otelcol-contrib` (`create_schema: true`) | `signoz-schema-migrator` (one-shot container) | `hdx-otel-collector` (ClickStack) on first data arrival |
| When tables are created | Collector startup | Before any collector starts | On first OTLP write |
| Schema portability | Generic — readable by any SQL tool | SigNoz-specific — `query-service` expects exact column names | Generic-ish — standard `otel_*` naming but with HyperDX-specific indexes |
| Schema upgrade path | Automatic (recreate on restart) | Bump migrator image tag | Re-deploy ClickStack collector |

---

## 7. OpAMP — HyperDX Only

Neither Grafana nor SigNoz use OpAMP. It is specific to HyperDX's ClickStack collector.

The ClickStack collector runs in **supervisor mode** — it has no static config file. Instead it connects to `hdx-app:4320` on startup and receives its full pipeline config (ClickHouse DSN, auth middleware, sampling rules) pushed over the wire. This enables:
- **Auth key delivery** — ingestion key is generated at runtime in MongoDB; OpAMP is how the app tells the collector which key to enforce
- **UI-driven reconfiguration** — pipeline changes pushed from HyperDX UI without restarting the collector
- **Fleet management** — one OpAMP server can manage many collectors

**Tradeoff:** the collector is useless until OpAMP delivers a config. If `hdx-app` is slow to start, the collector sits idle — port 14317 is bound but no pipelines run.

---

## 8. Why the Cascade Happens (per platform)

```
Grafana
  └── otelcol-contrib  →  create_schema: true  →  MergeTree tables
        └── No ZK, no migrator, no XML, no auth

SigNoz
  └── SigNoz custom exporters (no create_schema)
        └── schema-migrator  →  ReplicatedMergeTree + ON CLUSTER DDL
              └── ON CLUSTER  →  ZK task queue  →  clickhouse-external-config.xml  →  port 9009

HyperDX
  └── ClickStack collector (OpAMP-configured)
        └── MergeTree tables created on first write  →  No ZK, no migrator, no XML
              └── Auth via ingestion key delivered by OpAMP from MongoDB
```

---

## 9. Data Flow Comparison

**Grafana:**
```
Service → otelcol-contrib (clickhouse exporter) → ClickHouse (otel db, MergeTree)
Grafana UI → ClickHouse SQL → dashboards
```

**SigNoz:**
```
Service → sidecar otelcol-contrib (otlp exporter)
  → signoz-otel-collector (custom exporters) → ClickHouse (3 signoz_* dbs, ReplicatedMergeTree)
                                                      ↑
                                        schema-migrator (one-shot, ON CLUSTER DDL)
SigNoz UI (localhost:3301) → query-service → ClickHouse
```

**HyperDX:**
```
Service → sidecar otelcol-contrib
  ├── traces + logs: otlp exporter + Authorization header
  │     → hdx-otel-collector (ClickStack, OpAMP-configured)
  │           → ClickHouse (default db, MergeTree) — otel_traces, otel_logs
  │                         ↑ pipeline config pushed via OpAMP
  │                     hdx-app ←→ hdx-mongodb (ingestion keys, dashboards)
  └── metrics: clickhouse exporter (direct, no auth header needed)
        → ClickHouse port 9000 (native TCP) — otel_metrics_gauge/sum/histogram
HyperDX UI (localhost:3301) → hdx-app → ClickHouse HTTP
```

---

## 10. At-a-Glance Summary

| | Grafana | SigNoz | HyperDX |
|---|---|---|---|
| Zookeeper | No | Yes | No |
| Schema migrator | No | Yes | No |
| Custom OTel exporter | No | Yes | Yes (ClickStack for traces/logs; `clickhouse` exporter for metrics) |
| Auth on ingestion | No | No | Yes (API key) |
| App state storage | None | SQLite | MongoDB |
| UI port | `:3000` | `:3301` | `:3301` |
| Table engine | MergeTree | ReplicatedMergeTree | MergeTree |
| CH database | `otel` | `signoz_*` | `default` |
| CH version | 24.8 | 24.1.5 | 26.5 |
| Dynamic collector config | No | No | Yes (OpAMP) |
| Setup complexity | Low | High | Medium |
| Metrics visualization | Yes (dashboards, panels) | Yes (built-in) | No — chart builder is hardcoded to Traces/Logs/Sessions; `otel_metrics_*` tables not accessible from UI |
