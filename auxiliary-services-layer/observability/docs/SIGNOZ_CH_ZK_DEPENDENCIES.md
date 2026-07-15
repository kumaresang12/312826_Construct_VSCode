# SigNoz + ClickHouse + Zookeeper — Dependency Overview

## Summary

Three components form the observability storage stack. Each has a distinct responsibility and a hard dependency on the one below it.

---

## The Three Components

### 1. ClickHouse (Storage Engine)
ClickHouse stores all OTel data — traces, logs, and metrics. It is a columnar database optimised for high-throughput writes and analytical queries (exactly what observability data needs).

**Important:** ClickHouse does not auto-create tables on first connect. Tables must exist before any data can be written. It is purely a storage engine — schema management is the responsibility of the application layer.

### 2. SigNoz Schema Migrator (Schema Bootstrap)
SigNoz ships a one-shot container (`signoz/signoz-schema-migrator`) whose sole job is to create the ClickHouse schema on first run. It creates three databases and ~40 tables across traces, logs, and metrics.

It uses a **single common schema for all deployment sizes** — from a single node to a 10-node cluster. This is why the schema uses `ReplicatedMergeTree` and `ON CLUSTER` DDL, even on a single node.

The migrator tracks applied migrations in a `schema_migrations` table inside ClickHouse itself, making re-runs idempotent and safe.

### 3. Zookeeper (Cluster Coordination)
Zookeeper is required because of the table engine choice (`ReplicatedMergeTree`) made by the schema migrator. It serves as ClickHouse's coordination layer and is responsible for:

- Registering the cluster topology (which nodes exist)
- Queuing and distributing DDL tasks (`CREATE TABLE ON CLUSTER`)
- Tracking replication state across nodes

Without Zookeeper, `CREATE TABLE ... ON CLUSTER cluster` fails immediately — ClickHouse has nowhere to write the DDL task or register the table's replication log.

---

## Why `ReplicatedMergeTree`?

SigNoz's schema migrator uses one set of SQL for both single-node and multi-node deployments:

```sql
CREATE TABLE signoz_traces.signoz_index_v2 ON CLUSTER cluster
ENGINE = ReplicatedMergeTree('/clickhouse/tables/{shard}/signoz_index_v2', '{replica}')
ORDER BY (...)
```

- `ON CLUSTER cluster` — distributes the DDL to every node in the cluster via Zookeeper's task queue
- `ReplicatedMergeTree` — keeps data in sync across replicas; Zookeeper coordinates which replica is the leader and tracks the replication log
- `{shard}` / `{replica}` — placeholders filled from ClickHouse macros config; on a single node these are simply `01` / `01`

On a single node this is overhead with no active replication. On a multi-node cluster it enables horizontal scaling and fault tolerance with zero schema changes.

---

## Dependency Chain

```
You want to store OTel data
        │
        ▼
ClickHouse must have tables before any write
        │
        ▼
Schema Migrator creates tables using ReplicatedMergeTree + ON CLUSTER
        │
        ▼
ReplicatedMergeTree + ON CLUSTER requires Zookeeper
```

---

## Architecture Diagram

```mermaid
flowchart TD
    OTel["OTel Collectors\n(ASL / IH / EM)"]
    SigNoz["SigNoz\n(Query Service + Frontend)"]
    Migrator["Schema Migrator\nsignoz/signoz-schema-migrator\none-shot on startup"]
    CH["ClickHouse\nStorage Engine\nport 9000"]
    ZK["Zookeeper\nCluster Coordinator\nport 2181"]

    OTel -->|"write spans/logs/metrics\nOTLP gRPC :24317"| CH
    SigNoz -->|"read traces/logs/metrics\ntcp :9000"| CH
    Migrator -->|"CREATE DATABASE\nCREATE TABLE ON CLUSTER\n~40 migrations"| CH
    CH -->|"ReplicatedMergeTree\nregisters tables +\nDDL task queue"| ZK
    Migrator -.->|"runs once\nthen exits"| Migrator

    style Migrator fill:#2d4a2d,color:#fff
    style ZK fill:#4a2d2d,color:#fff
    style CH fill:#2d2d4a,color:#fff
```

---

## Single-Node vs Multi-Node

| Concept | Multi-node purpose | Our single-node reality |
|---|---|---|
| `ON CLUSTER` | Creates tables on all N nodes simultaneously | Creates table on 1 node via ZK task queue |
| `ReplicatedMergeTree` | Keeps N replicas in sync | Registers in ZK, no active replication |
| `Distributed` table | Routes queries/writes across shards | Routes to itself |
| Zookeeper | Coordinates N nodes | Talks to 1 node — necessary but quiet |
| Schema Migrator | Run once per cluster setup | Run once; exits immediately on re-run if schema exists |

---

## Startup Order

```mermaid
sequenceDiagram
    participant ZK as Zookeeper
    participant CH as ClickHouse
    participant M as Schema Migrator
    participant QS as SigNoz Query Service
    participant OC as OTel Collectors

    ZK->>ZK: Start, listen on :2181
    CH->>ZK: Connect, register cluster
    Note over CH: Empty — no SigNoz tables yet
    M->>CH: Connect via tcp://host:9000
    M->>ZK: ON CLUSTER → write DDL tasks to /clickhouse/task_queue/ddl
    ZK->>CH: Distribute DDL tasks
    CH->>CH: Execute CREATE TABLE × 40
    CH->>ZK: Write replication logs per table
    M->>M: Exit (one-shot)
    QS->>CH: Connect, issue SELECT queries
    OC->>CH: Connect, write spans/logs/metrics
```

---

## Key Takeaway

> Zookeeper is not a SigNoz requirement — it is a **ClickHouse requirement** that is triggered by SigNoz's schema design choice (`ReplicatedMergeTree`), which in turn exists because SigNoz ships one schema for all cluster sizes.
