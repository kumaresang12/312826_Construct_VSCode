# Phase 0+1 Observability Architecture

## Overview

This phase establishes a zero-code-change observability pipeline for the Auxiliary Service Layer (ASL). No modifications were made to the ASL Python source. All signal collection happens externally by attaching to the Docker runtime.

Two signal types are collected: **container logs** and **Docker engine metrics**. Both flow through a single OpenTelemetry Collector pipeline into ClickHouse, where they are queryable via SQL and visualisable in Grafana.

---

## Components

### Auxiliary Service Layer (`canvas-asl`)
FastAPI application running on port 8001. Writes plaintext logs to stdout via Python's stdlib `logging` module (`%(asctime)s [%(levelname)s] %(name)s: %(message)s`). Has no awareness of the observability pipeline — it emits nothing explicitly to any observability system.

### OpenTelemetry Collector (`canvas-otel-collector`)
The central collection and routing component. Runs the `otel/opentelemetry-collector-contrib` image, which includes the `docker_stats` and `filelog` receivers and the ClickHouse exporter. It is the only component that talks to both the Docker runtime and ClickHouse.

Two receivers are active:

| Receiver | Source | Signal type |
|---|---|---|
| `docker_stats` | Docker Engine API via `/var/run/docker.sock` | Metrics |
| `filelog` | Docker JSON log files at `/var/lib/docker/containers/*/` | Logs |

### ClickHouse (`canvas-clickhouse`)
Column-oriented OLAP database storing all collected signals. The OTel exporter auto-creates the schema on first insert. Metrics are split across tables by OTel metric type:

| Table | Contents |
|---|---|
| `otel.otel_logs` | All container stdout/stderr lines |
| `otel.otel_metrics_gauge` | Instantaneous values — CPU %, memory bytes, block I/O |
| `otel.otel_metrics_sum` | Cumulative counters — network rx/tx bytes |
| `otel.otel_metrics_exponential_histogram` | Latency distributions (none in this phase) |

### Grafana (`canvas-grafana`)
Visualisation layer. Connected to ClickHouse via the `grafana-clickhouse-datasource` plugin, provisioned automatically on first boot. No dashboards are pre-built in this phase — the `Explore` view is used for ad-hoc SQL queries.

---

## Data Flow

```
┌─────────────────────────────────────────────────────────────┐
│  Docker Engine (host VM)                                     │
│                                                              │
│  canvas-asl ──► stdout/stderr ──► JSON log file on disk     │
│  canvas-asl ──► resource usage ──► Docker Engine API        │
│  canvas-postgres ──► stdout/stderr ──► JSON log file        │
│  canvas-clickhouse ──► stdout/stderr ──► JSON log file      │
└────────────────────────┬────────────────────────────────────┘
                         │
          ┌──────────────▼──────────────┐
          │   OTel Collector             │
          │                             │
          │  filelog receiver           │
          │  • tails /var/lib/docker/   │
          │    containers/*/*.log       │
          │  • parses Docker JSON fmt   │
          │  • extracts: body, stream,  │
          │    timestamp, file path     │
          │                             │
          │  docker_stats receiver      │
          │  • polls Docker API v1.44   │
          │    every 10s                │
          │  • per-container: CPU %,    │
          │    mem, net I/O, block I/O  │
          │                             │
          │  resourcedetection proc.    │
          │  • adds host.name, os.type  │
          │                             │
          │  batch processor            │
          │  • buffers up to 1000 rows  │
          │    or 5s, whichever first   │
          │                             │
          │  clickhouse exporter        │
          │  • TCP to clickhouse:9000   │
          │  • LZ4 compressed           │
          │  • auto-creates schema      │
          │  • TTL: 72h (experiment)    │
          └──────────────┬──────────────┘
                         │
          ┌──────────────▼──────────────┐
          │   ClickHouse (port 9000)    │
          │   database: otel            │
          │                             │
          │   otel_logs                 │
          │   otel_metrics_gauge        │
          │   otel_metrics_sum          │
          └──────────────┬──────────────┘
                         │
          ┌──────────────▼──────────────┐
          │   Grafana (port 3000)       │
          │   datasource: ClickHouse    │
          │   native TCP port 9000      │
          └─────────────────────────────┘
```

---

## Signal Details

### Logs
Docker writes each container's stdout/stderr as newline-delimited JSON to a file on the host VM:
```
/var/lib/docker/containers/<container-id>/<container-id>-json.log
```
Each line has the format:
```json
{"log": "2026-07-08 14:13:00 [INFO] app.main: Starting...\n", "stream": "stdout", "time": "2026-07-08T14:13:00.000Z"}
```
The filelog receiver parses this structure. After processing, the `log` field becomes the record `Body` in `otel_logs`. The `stream` field (`stdout`/`stderr`) is stored as `LogAttributes['log.iostream']`. The container is identifiable via `LogAttributes['log.file.path']` which contains the full path including the container ID.

Because the ASL uses plaintext logging (not structured JSON), log lines land in `Body` as a single unstructured string. Field-level filtering (e.g. filtering by `logger` name or `level`) requires SQL `LIKE` or `match()` expressions in this phase.

### Metrics
The `docker_stats` receiver polls the Docker Engine API every 10 seconds and emits per-container metrics. Key metrics available:

| Metric name | Table | Unit | Description |
|---|---|---|---|
| `container.cpu.percent` | `otel_metrics_gauge` | % | CPU utilisation |
| `container.memory.usage.total` | `otel_metrics_gauge` | bytes | RSS memory |
| `container.memory.percent` | `otel_metrics_gauge` | % | Memory vs limit |
| `container.blockio.io_service_bytes_recursive` | `otel_metrics_gauge` | bytes | Disk read/write |
| `container.network.io.usage.rx_bytes` | `otel_metrics_sum` | bytes | Network received |
| `container.network.io.usage.tx_bytes` | `otel_metrics_sum` | bytes | Network sent |

Container identity is carried in the `Attributes` map column on each metrics table. The container name is at `Attributes['container.name']`.

---

## Scope and Limitations

**What this phase covers:**
- Infrastructure-level visibility: is the ASL alive, how much resource is it using, what is it printing.
- All containers in the compose stack are monitored (ASL, postgres, clickhouse, grafana), not only the ASL.

**What this phase does not cover:**
- **Request-level traces** — no span-per-HTTP-request. Latency per endpoint, error rates, and distributed traces require Phase 2 (OpenTelemetry SDK instrumentation or auto-instrumentation wrapper).
- **Structured log fields** — log lines are unstructured text. Correlation IDs, tenant IDs, and per-field aggregation require Phase 3 (structured logging with JSON formatter).
- **Custom business metrics** — agent creation counts, token usage, queue depth. These require Phase 4 (explicit SDK metrics instrumentation).
- **Alerting** — no alert rules are configured in Grafana in this phase.
