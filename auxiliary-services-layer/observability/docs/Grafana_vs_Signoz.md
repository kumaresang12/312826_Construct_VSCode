# Grafana vs SigNoz — Observability Stack Comparison

Tracks the changes made when shifting from the Grafana-based stack (last commit `90c6e12`) to the SigNoz-based stack (current). Maintained as a live doc — update when the stack changes.

---

## 1. ClickHouse Container (`docker-compose.yml`)

| Aspect | Grafana (`90c6e12`) | SigNoz (current) |
|---|---|---|
| Image | `clickhouse-server:24.8` | `clickhouse-server:24.1.5-alpine` |
| Default database | `CLICKHOUSE_DB: otel` | `CLICKHOUSE_DB: default` |
| Zookeeper dependency | None | `depends_on: zookeeper-1` |
| Port 9009 (interserver) | Not exposed | Exposed — required even in single-node mode |
| Config mount | None | `clickhouse-external-config.xml` mounted into `config.d/` |
| Healthcheck host | `localhost` | `127.0.0.1` — Alpine resolves `localhost` to `[::1]`, breaking the check |

---

## 2. Zookeeper (`docker-compose.yml`)

| Aspect | Grafana | SigNoz |
|---|---|---|
| Zookeeper container | Does not exist | `zookeeper:3.7` on port 2181 |
| Why added | N/A | SigNoz schema uses `ReplicatedMergeTree` which requires Zookeeper for DDL task queue and replication coordination |

---

## 3. New File: `signoz/clickhouse-external-config.xml`

| Aspect | Grafana | SigNoz |
|---|---|---|
| File exists | No | Yes |
| Purpose | N/A | Tells ClickHouse where Zookeeper is (`<zookeeper>`), defines the `cluster` topology (`<remote_servers>`), sets `{shard}`/`{replica}` macros, sets DDL task queue path in ZK |
| Cluster name | N/A | Must be exactly `cluster` — SigNoz migrations hardcode `ON CLUSTER cluster` |

---

## 4. OTel Collector Exporter (`otel-collector-config.yaml`)

| Aspect | Grafana | SigNoz |
|---|---|---|
| Exporter | `clickhouse` (standard `otelcol-contrib`) | `otlp` — forwards to SigNoz collector; does not write to CH directly |
| Writes to ClickHouse | Directly | No — SigNoz collector handles the CH write |
| `create_schema: true` | Present — auto-creates tables on startup | Removed — schema migrator owns table creation |
| Table names | `otel_logs`, `otel_traces`, `otel_metrics` | `signoz_logs`, `signoz_traces`, `signoz_metrics` (3 separate databases) |
| Table engine | Plain `MergeTree` (no Zookeeper needed) | `ReplicatedMergeTree` (Zookeeper required) |
| Attribute storage | All attributes in `Map(String, String)` column | Hot attributes extracted as dedicated columns; remainder in map |
| Schema portability | Generic — any SQL tool can read it | SigNoz-specific — query-service expects exact column names |

---

## 5. SigNoz Stack — New (`signoz-docker-compose.yml`)

All of these are net-new; nothing equivalent existed in the Grafana setup.

| Service | Role |
|---|---|
| `schema-migrator` | One-shot container — creates ~40 ClickHouse tables across 3 databases on first run, then exits. Idempotent via `schema_migrations` table in CH. |
| `signoz-otel-collector` | Receives OTLP on `:24317/:24318`, writes traces + logs to CH using SigNoz custom exporters (`clickhousetraces`, `clickhouselogsexporter`) |
| `signoz-otel-collector-metrics` | Separate collector for metrics — uses `clickhousemetricswrite` exporter |
| `query-service` | Reads from ClickHouse, serves SigNoz API on `:8080` |
| `frontend` | SigNoz UI on `:3301`, proxies API to query-service |
| `alertmanager` | Alert routing — requires `--queryService.url=http://query-service:8085` |

---

## 6. Grafana Files — Present Then, Inactive Now

These files still exist in the repo but are no longer wired into any running compose stack.

| File | What it did |
|---|---|
| `grafana/provisioning/datasources/clickhouse.yaml` | Pointed Grafana at `host.docker.internal:9000`, database `otel` |
| `grafana/provisioning/dashboards/asl-overview.json` | ASL service metrics dashboard |
| `grafana/provisioning/dashboards/distributed-traces.json` | Distributed trace waterfall dashboard |

---

## 7. Why the Cascade Happens

The entire Zookeeper + migrator + XML config requirement flows from one decision: SigNoz ships **one schema for all cluster sizes** using `ReplicatedMergeTree + ON CLUSTER`.

```
Grafana setup
  └── otelcol-contrib clickhouse exporter
        └── create_schema: true → MergeTree tables created on startup
              └── No ZK, no migrator, no XML config needed

SigNoz setup
  └── SigNoz custom exporters (no create_schema capability)
        └── Schema migrator → ReplicatedMergeTree + ON CLUSTER DDL
              └── ON CLUSTER requires ZK task queue
                    └── ZK requires clickhouse-external-config.xml
                          └── interserver port 9009 required
```

---

## 8. Data Flow Comparison

**Grafana:**
```
Service → otelcol-contrib → ClickHouse (otel db, MergeTree tables) → Grafana reads via SQL
```

**SigNoz:**
```
Service → sidecar otel-collector → signoz-otel-collector → ClickHouse (3 signoz_* dbs, ReplicatedMergeTree)
                                                                              ↑
                                                               schema-migrator (one-shot)
SigNoz UI (localhost:3301) → query-service → ClickHouse
```
