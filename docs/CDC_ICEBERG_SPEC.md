# Spec: Postgres to Iceberg CDC, read by ClickHouse and MotherDuck

Status: built, and run only on the local Docker stack (source `docker`, catalog `local`), 2026-12-25.

- **Passed locally (measured):** tests 1 to 7 and the recovery scenarios in section 11, all through the harness in `cdc/test/`.
- **Pending on cloud services:** everything on Neon, Basin Catalog, R2, and MotherDuck, including tests 8 and 9 and the query that peeks at the slot on Neon.
- **Pending elsewhere:** the CI job on GitHub, and loading the LaunchAgent that runs the schedule.
- **Unit tests only:** the R2 usage check and the MotherDuck path of `pnpm cdc:status`.

Claims marked **(measured)** were observed on the local stack.
Claims with a source number come from current docs or source code.
Claims marked **(inferred)** are reasoning that a test must confirm.
Items marked **OQ** are open questions, listed at the end.

## Verdict on the proposed design

The design holds, and I found no blocker.
Six changes came out of checking it:

1. **Enums should stop being a problem.** Debezium emits a Postgres enum as a string [1], so `ALTER TYPE ... ADD VALUE`, the main PeerDB failure, needs no change in Iceberg or either warehouse.
2. **Truncates need their own mechanism.** Debezium's flattening transform always drops truncate events [2], so section 5 adds a marker table.
3. **Write Iceberg format v2.** The sink now defaults to v3 [3], and an append-only log needs nothing from v3.
4. **Use ClickHouse 26.12, not the LTS.** `DataLakeCatalog` became GA there [4], and a bug that broke some S3-compatible REST catalogs since 26.8 was fixed there [4].
5. **R2 Data Catalog is now called Basin Catalog** and is GA [5].
6. **Debezium runs as a short drain job, not a daemon, against Neon.** A connected subscriber keeps a Neon compute awake [6], so the connection is the on/off switch. Section 2 describes the run cycle.

A scheduled full export to Parquet would be simpler at this size.
It is rejected because meeting the 5 to 10 minute freshness target would mean constant full exports.
It remains the fallback if milestone 1 fails.

## 1. Goals and non-goals

**Goals**
- Land maindeck's Postgres changes in Iceberg once, and read them from both warehouses.
- Run against either the local Docker Postgres or the production Neon project, chosen by configuration.
- Be queryable within 10 minutes of commit while the source is active. A suspended Neon compute has no new commits, so nothing goes stale while it sleeps.
- Leave Neon free to scale to zero whenever the app is idle.
- Survive schema changes, crashes, and duplicates with a documented recovery for each.
- Cost about $0/month.

**Non-goals**
- Hosting the job anywhere but a local machine. It runs from a launchd LaunchAgent on that machine, so changes made while the machine is off wait for the next run.
- High availability, exactly-once delivery, or AWS.
- Replicating auth data: `user`, `session`, `account`, and `verification` are excluded.

## 2. Architecture

```
 Source (one of)             Local Docker        Cloud
 Docker Postgres 16 --+
                      +--pgoutput--> Debezium Server --> R2 bucket + Basin Catalog
 Neon (production) ---+                                    |                |
                                                           |                |
 ClickHouse (DataLakeCatalog) <----------------------------+                |
   dbt views                                         MotherDuck <-----------+
                                                       dbt views
```

### Source profiles

`CDC_SOURCE` selects the source and `CDC_MODE` selects how Debezium runs.
Everything downstream of Debezium is identical for both sources.

| Setting | `docker` | `neon` |
|---|---|---|
| Connection | Compose service | Direct connection string; pooled connections do not support logical replication [6] |
| Default `CDC_MODE` | `daemon` | `drain` |
| `wal_level=logical` | Compose command flag | Project setting: irreversible, project-wide, and restarts every compute [6] |
| WAL cap | `max_slot_wal_keep_size=10GB` | Not configurable; none documented [6] |
| Slot limit | Default | 10 slots and 10 WAL senders [6] |
| Offset file and slot name | One per source and instance | One per source and instance |

Each source writes to its own Iceberg namespace, so Docker test data never mixes with production rows.
`CDC_INSTANCE` separates two databases of the same kind, such as a rehearsal and production on Neon.

- It is optional, and holds 1 to 32 lowercase letters, digits, or underscores.
- It is appended as `_<instance>` to every derived name.
  With `CDC_SOURCE=neon` and `CDC_INSTANCE=rehearsal`, the slot and publication are `maindeck_cdc_neon_rehearsal`, the namespace is `maindeck_neon_rehearsal`, the state file is `state-neon_rehearsal.json`, and the dbt schema is `current_state_neon_rehearsal`.
  The offset file follows the same rule.
- Production runs with it unset.

On Neon, the wrapper state also records the Neon project and endpoint ids.
Every command that reads the state refuses to run if they differ from the configuration.

`daemon` against Neon is allowed for debugging, but the compute stays awake for as long as it runs.

### Run cycle in `drain` mode

A launchd LaunchAgent starts the wrapper every 10 minutes, as [the runbook](runbook/cdc.md#schedule-the-drain-cycle) describes.
One cycle:

1. **Gate.** Drain if no drain has completed yet, if the last one ended 24 hours ago or more, or if it left tables with unconfirmed changes (step 5).
   Otherwise, ask the Neon API whether the endpoint has been active since the last drain ended, and exit if it has not.
   The call must not wake the compute **(inferred, OQ7)**.
2. **Fence.** Insert a row into `cdc.heartbeat` and record `pg_current_wal_lsn()` as the target.
3. **Stream.** Start Debezium. It resumes from the saved offset.
4. **Stop.** When the slot's `confirmed_flush_lsn` reaches the target, send SIGTERM.
   That position only advances after the sink has committed **(inferred)**.
   In test 7, every fence was visible in ClickHouse and DuckDB once its cycle ended **(measured)**.
5. **Peek and check.** After Debezium stops, look at the slot's remaining changes without advancing it, and save the published tables that still have unconfirmed changes.
   On the same connection, run the source-side checks from section 8, then disconnect.

- **Trailing rows.** Debezium acknowledges the commit before the last row it received, so a lone fence on an idle source is never confirmed **(measured)**. The wrapper writes another `cdc.heartbeat` row after starting Debezium and every 30 seconds until the fence is confirmed.
- **First run.** A new slot starts past any earlier fence, so the wrapper writes the fence only once the slot exists. Otherwise the drain would stop mid-snapshot.
  Debezium stops its engine if creating the slot takes longer than 40 seconds, for example because a transaction stays open.
  The cycle then fails, and the next cycle tries again **(measured)**.
- **Hard cap:** a cycle that runs longer than 15 minutes is stopped and reported as failed.
  Until a source completes its first drain, the cap is 2 hours, because that run carries the initial snapshot.
  The cap also guards against a Debezium that retries forever: the container stays up and reports healthy through storage outages and publication errors **(measured)**.
- **Sink failure.** When the sink fails while running, for example on an incompatible column type change, Debezium's engine stops but its process stays up.
  The wrapper detects that Debezium stopped streaming, stops the container, and fails the cycle, which counts toward the halt.
  In `daemon` mode, the wrapper exits non-zero with an alert.
  The Compose health check reads Debezium's liveness endpoint, `/q/health/live` on port 9000 inside the container.
  A drain cycle fails about 26 seconds after the engine stops, and the daemon exits after about 35 seconds **(measured)**.
- **Halt after three failures.** After three failed or capped cycles in a row, `pnpm cdc:cycle` exits 1 without starting Debezium until `pnpm cdc:resume` runs **(measured)**.
  - Only failures after the wrapper has connected to the source count, and a cycle that is killed after that point also counts.
  - Gate, Neon API, and connection failures are recorded in `lastAttempt` but do not count, so an offline laptop does not halt the pipeline.
  - A completed drain resets the count, and a gate skip leaves it unchanged.
  - **Known limit:** a connection attempt that wakes Neon and then fails is not counted, so it can repeat at every scheduled run.
- **Missing slot.** The wrapper records that it has seen the slot as soon as the slot exists.
  If the slot is later missing, or its `wal_status` is `lost`, the wrapper refuses to start, because Debezium would resume with a gap.
  Recovery is the full re-snapshot in section 7.
- **Snapshot mode.** The wrapper passes `CDC_SNAPSHOT_MODE` to the container: `initial` until the source completes its first drain, and `no_data` afterwards.
  In `daemon` mode, the switch happens once a fence written after the slot existed is confirmed.
- **Known gap in the gate.** The peek in step 5 finds writes that landed during the drain, and the next gate then drains without asking the Neon API.
  One window remains: a write that commits after the peek, but before the drain ends plus `CDC_NEON_ACTIVITY_MARGIN_SECONDS` (60 by default), and has no later write after it.
  It can wait for the next forced drain, up to 24 hours.
  The margin exists only because the pipeline's own connections may count as activity (**OQ7**).
- A steady-state cycle takes 20 to 29 seconds on Docker **(measured over 20 cycles)**.
- **Forced drain every 24 hours.** Neon removes a slot whose `flush_lsn` has not moved for about 40 hours [6], and its docs do not say whether a suspended compute is exempt (**OQ8**).
- **Lock files** stop two wrapper processes overlapping.
  The lock is shared by all sources and instances on a machine, because there is one Debezium container.
  Each process writes its own `debezium.lock.<uuid>` file in the state directory and backs off if it finds another live one, so two simultaneous starts may both back off.
- **Orphaned Debezium.** A wrapper run that takes the lock stops any Debezium container it finds running, raises an alert, continues with its own work, and exits 1 **(measured for `pnpm cdc:cycle`)**.
- The slot persists between cycles and holds WAL from the last acknowledged position.

- **Local stand-in for the cloud.** `CDC_CATALOG=local` replaces R2 and Basin Catalog with MinIO-compatible storage and the Apache Iceberg REST fixture in the same Compose project, and dbt targets a local DuckDB file. `CDC_CATALOG=basin` and a MotherDuck token switch to the cloud. Only the local path has been run.
- **Neon needs Basin.** With `CDC_SOURCE=neon`, the wrapper requires `CDC_CATALOG=basin`, unless `CDC_ALLOW_NEON_LOCAL_CATALOG=true` is set for a rehearsal.
  With `CDC_SOURCE=neon`, it also rejects `CDC_WRAPPER_HOST` and `CDC_WRAPPER_PORT`, so the wrapper and Debezium always reach the same database.
- **Basin needs complete settings.** On any source, `CDC_CATALOG=basin` requires `CDC_CATALOG_URI` (https), `CDC_CATALOG_WAREHOUSE` (not `s3://`), `CDC_CATALOG_TOKEN`, and `CDC_CATALOG_READ_TOKEN`.
  The wrapper checks them, and so do the container start scripts.
- One Iceberg table per source table, holding flattened change rows and only ever appended to. The sink creates a table when its first row arrives, so an empty source table has no Iceberg table **(measured)**.
- Flattened, not the nested Debezium envelope, because ClickHouse cannot read Iceberg tables whose nested structures changed [7]. With an envelope, every added column would be that kind of change.
- Current state is computed by dbt views in each warehouse, so freshness depends only on the commit interval.

### Component versions

| Component | Pin | Reason |
|---|---|---|
| Postgres | 16 (`postgres:16-alpine`) locally | Matches the repo's `docker-compose.yml`; Neon's version is **OQ6** |
| `debezium-server-iceberg` | 1.3.0.Final | Debezium 3.7.0, Iceberg 1.12.0; 1.2.1 fixed a table corruption bug [3]. The image is amd64 only and runs emulated on Apple silicon **(measured)** |
| ClickHouse | 26.12.6.9 (`-ubuntu` image) | See verdict, item 4. The default image has no shell for the init script |
| Local catalog | `apache/iceberg-rest-fixture:1.10.1` | Apache-maintained, one container, no authentication |
| Local object storage | `pgsty/silo` | `minio/minio` can no longer be pulled |
| MotherDuck client | DuckDB 2.0.1 | Newest MotherDuck supports [8]; Iceberg catalogs need 1.5.2+ [9] |
| dbt | core 1.12.8, clickhouse 1.10.4, duckdb 1.12.0 | Installed together, and both targets run against the local stack **(measured)** |

**Sink maturity:** a community project linked from Debezium's docs, active, at 1.0 since November 2025.
Two open issues matter: no exactly-once delivery (#773), and snapshots restarting after an offset flush timeout (#747) [3].

## 3. Configuration

Key Debezium settings; property names are from [1] and [3]:

```properties
debezium.source.plugin.name=pgoutput
debezium.source.publication.autocreate.mode=filtered
debezium.source.table.exclude.list=<built from CDC_EXCLUDED_TABLES in cdc/config.env>
debezium.source.column.exclude.list=public.card.search_tsv
debezium.source.snapshot.mode=${CDC_SNAPSHOT_MODE}
debezium.source.signal.data.collection=cdc.signal
debezium.source.lsn.flush.mode=connector
debezium.source.decimal.handling.mode=precise
debezium.source.time.precision.mode=isostring
debezium.source.max.batch.size=20000
debezium.source.max.queue.size=40000
debezium.source.offset.storage=org.apache.kafka.connect.storage.FileOffsetBackingStore
debezium.source.offset.flush.interval.ms=0

debezium.sink.batch.batch-size-wait=MaxBatchSizeWait
debezium.sink.batch.batch-size-wait.max-wait-ms=${CDC_MAX_WAIT_MS}

debezium.sink.iceberg.type=rest
debezium.sink.iceberg.upsert=false
debezium.sink.iceberg.format-version=2
debezium.sink.iceberg.allow-field-addition=true
debezium.sink.iceberg.create-identifier-fields=false

debezium.transforms=unwrap
debezium.transforms.unwrap.type=io.debezium.transforms.ExtractNewRecordState
debezium.transforms.unwrap.delete.tombstone.handling.mode=rewrite
debezium.transforms.unwrap.add.fields=op,table,source.lsn,source.txId,source.ts_ns,source.snapshot,ts_ms
```

- **Commit interval in `daemon` mode:** a commit happens every 5 minutes, or sooner once 20,000 rows queue up. The wait is skipped during snapshots, so an initial load makes many small commits.
- **Commit interval in `drain` mode:** the schedule sets the pace, so the wrapper sets `max-wait-ms` to 10000. A drain should not sit connected waiting for a batch to fill.
- **Captured tables are everything in `public` except `CDC_EXCLUDED_TABLES`.** That list lives only in `cdc/config.env` and feeds both the setup script and Debezium's exclude list. A new table is captured once `pnpm cdc:setup` has run.
- **Offsets are flushed after every batch.** `AlwaysCommitOffsetPolicy` fails at startup in Debezium 3.7.0 **(measured)**, so `offset.flush.interval.ms=0` does the same job.
- **Offsets live on a Docker volume**, not in Iceberg. This avoids a cloud commit per batch.
  - After the first completed drain, losing the offset file does not cause a re-snapshot.
    Debezium starts with `no_data` and resumes from the slot; in the local test it took no snapshot and the change log grew by only the 6 new rows **(measured)**.
  - Before the first completed drain, Debezium starts with `initial` and takes the snapshot again.
  - A deliberate full re-snapshot therefore needs the wrapper state file moved aside as well as the offset file deleted.
- **`lsn.flush.mode=connector`** makes the connector report `flush_lsn` progress, which Neon requires to keep the slot [6].
- **Fence rows, not a Debezium heartbeat.** The wrapper inserts into `cdc.heartbeat` once per drain cycle, and on a 5-minute timer in `daemon` mode.
  In `daemon` mode, it polls for a new slot every 10 seconds for up to 5 minutes, and writes fences only once the slot exists.
  The row advances the slot when captured tables are idle and doubles as the freshness signal. Debezium's `heartbeat.action.query` is not used, because a periodic write would keep a Neon compute awake.
- **`REPLICA IDENTITY FULL` on every captured table.** With the default identity, an update that leaves a large jsonb untouched arrives as `__debezium_unavailable_value` [1]. Repairing that downstream means searching back for the last real value in every model. FULL costs extra WAL per update, which is acceptable at this volume.
- **Docker Postgres:** `wal_level=logical`, `max_slot_wal_keep_size=10GB`. The cap sacrifices the slot, not the disk, when Debezium is down too long.
- **Neon:** the source profile table in section 2 lists what differs. Retained WAL counts toward Neon storage **(inferred)**, so section 8 watches it.
- **Source setup is one idempotent SQL script** for both sources: the `cdc` schema with its three tables, `REPLICA IDENTITY FULL`, the truncate triggers, the Debezium role, and the publication.
  It runs statement by statement with no wrapping transaction, a 5-second `lock_timeout`, and a 30-second `statement_timeout`.
  A failure leaves the earlier statements applied, and running it again finishes the work.
  On Neon these are production schema changes and go through the checklist in milestone 5.
- **Catalog maintenance:** compaction to 128 MB files; snapshots expire after 7 days, keeping at least 10. Basin does not remove orphan files [5].

**Reader setup**
- **MotherDuck** documents R2 directly: an `ICEBERG` secret holding the API token, then `CREATE DATABASE ... (TYPE ICEBERG, ...)`, here with `read_only true` [9]. Added columns appear on the next query. New tables need a `DETACH`/`ATTACH` or a new connection [9].
- **ClickHouse** uses `ENGINE = DataLakeCatalog(...)` with `catalog_type='rest'`, `warehouse`, and `catalog_credential`. Its docs name only AWS S3 and Azure for vended credentials [10], and Cloudflare publishes no ClickHouse guide, so R2 is unconfirmed (**OQ1**). The fallback is explicit R2 S3 keys with `storage_endpoint`.

## 4. Change log schema

Each table has its source columns plus these:

| Column | Meaning |
|---|---|
| `__op` | `r` snapshot, `c` insert, `u` update, `d` delete |
| `__source_lsn` | WAL position; null on backfill rows **(measured)** |
| `__source_snapshot` | `incremental` on backfill rows, null on streamed rows **(measured)** |
| `__ts_ms` | Debezium processing time, called arrival time below |
| `__source_ts_ns` | Source time |
| `__source_txId`, `__table`, `__deleted` | Transaction id, table name, delete flag |

**Is LSN enough?** Only among rows of the same kind.
Section 5 defines the three kinds: streamed, incremental, and initial.

- **Among streamed rows, yes, per primary key (inferred).**
  Each change to a row writes its own WAL record, and row locks serialise writers of the same row, so LSN rises with each change even inside one transaction.
- **Between kinds, no.**
  Backfill rows have no LSN **(measured)**.
  A transaction that is open during a snapshot streams after it with a lower LSN **(inferred)**, and the views rank such a transaction correctly **(measured)**.
  Arrival time therefore decides between kinds.

LSN is not unique across rows, so it must never be used alone as a key.
A primary key change becomes a delete of the old key and an insert of the new one [1]; these are different keys, so they do not compete.
Test 3 covers both cases: a primary key change, and several changes to one row in one transaction **(measured)**.

**Type mapping.** The Iceberg column is from the sink source [11]; ClickHouse is from [7].

| Postgres | Iceberg | ClickHouse | MotherDuck (**OQ2**) |
|---|---|---|---|
| `numeric(10,2)` | `decimal(10,2)` | `Decimal(10,2)` | `DECIMAL(10,2)` |
| `timestamp(3)` | `timestamp` | `DateTime64(6)` | `TIMESTAMP` |
| `timestamptz` | `timestamptz` | `DateTime64(6,'UTC')` | `TIMESTAMPTZ` |
| `jsonb` | `string` | `String` | `VARCHAR` |
| `text[]` | `list<string>` | `Array(...)` | `VARCHAR[]` |
| enum | `string` | `String` | `VARCHAR` |

- The Iceberg and ClickHouse columns are confirmed **(measured)**. The last column was measured on local DuckDB 1.4.4 and 2.0.1, not MotherDuck; DuckDB reports `timestamptz` as `TIMESTAMP WITH TIME ZONE`.
- ClickHouse wraps every column except the key and arrays in `Nullable`, and reads a null `text[]` as `[]` where DuckDB reads null **(measured)**. The compare tool treats the two as equal for ClickHouse only.
- `__source_lsn`, `__source_txId`, and `__source_ts_ns` are `long`; `__ts_ms` is `timestamptz`; `__deleted` is the string `true` or `false` **(measured)**. `cdc.table_event.effective_lsn` is stored as a `bigint` so it compares numerically with `__source_lsn`.
- The sink's documented default for decimals is `double`, which would corrupt price checksums, hence `precise`.
- `numeric` without a precision does not map cleanly. Maindeck has none, and the CI check in section 6 rejects new ones.
- `card.search_tsv` is a generated column. Snapshots would read it but the stream would not, so it is excluded.

## 5. dbt model design

One macro, one view per table, two targets.
The dbt project lives in the top-level `dbt/` directory, outside `cdc/`, and is the only place that knows about layers above the change logs.

- **`raw`.** The change logs that Debezium lands, attached in each warehouse as the database `raw` and declared as the dbt source `raw`.
  The CDC project ends here.
- **`staging`.** One `stg_<table>` view per captured table, which collapses its change log to the current state.
- **Marts.** Analytics models go in the same project and select from the `stg_*` views, never from `raw`.

The namespace to read comes from `CDC_ICEBERG_NAMESPACE`, which is required.
The primary key comes from model config and may be composite.

```sql
with changes as (
  select *, case
    when __op <> 'r' then 'streamed'
    when __source_snapshot = 'incremental' then 'incremental'
    else 'initial'
  end as kind
  from {{ change_log(table) }}
), live as (
  select * from changes
  where (kind <> 'incremental' and __source_lsn >= {{ reset_lsn(table) }})
     or (kind = 'incremental' and coalesce(__ts_ms > {{ reset_arrival(table) }}, true))
), latest_per_kind as (
  select *, row_number() over (
    partition by {{ pk }}, kind
    order by __source_lsn desc,
      case when kind <> 'streamed' then __ts_ms end desc,
      __ts_ms
  ) as kind_rank
  from live
), ranked as (
  select *, row_number() over (
    partition by {{ pk }}
    order by __ts_ms desc, case when kind = 'streamed' then 1 else 0 end desc
  ) as final_rank
  from latest_per_kind
  where kind_rank = 1
)
select {{ columns }} from ranked where final_rank = 1 and __op <> 'd'
```

This is a simplified form of `dbt/macros/current_state.sql`.

- **Three kinds of row.**
  Inserts, updates, and deletes are `streamed`.
  Snapshot rows marked `incremental` are backfill rows.
  Every other snapshot row is `initial`, which includes rows from a blocking snapshot.
- **Within a kind, the highest LSN wins.**
  Snapshot rows with equal or null LSNs fall back to the latest arrival, so the newest backfill wins.
- **Between kinds, the latest arrival wins**, and a streamed row wins a tie.
- **Duplicates** share the same key, LSN, and operation, so `row_number()` keeps one.
  For streamed rows it keeps the earliest arrival, so a replay after a crash does not outrank a newer backfill.
- **`cdc.table_event`** holds `(table_name, kind, effective_lsn)`.
  - `reset_lsn` returns the highest `effective_lsn` for a table, or 0.
    Streamed and initial rows below it are ignored.
  - `reset_arrival` returns the earliest arrival time of that marker.
    Backfill rows that did not arrive after it are ignored; with no marker, all backfill rows count.
  - An `AFTER TRUNCATE` trigger on each captured table inserts a row with the current WAL insert position.
  - The setup script inserts one `bootstrap` row at LSN 0 if the table is empty, so the Iceberg table exists before the first truncate.
  - The full re-snapshot and the type-change recovery insert `reset` rows by hand.
- **Missing `__source_snapshot`.** A view built before that column exists in its change log ignores backfill rows, because they look like initial rows with no LSN.
- **Tests.** Five dbt tests check the result:
  - `no_null_position` fails if any row has no arrival time, or if a row that is not a backfill row has no LSN.
  - The others check for deleted keys, duplicate keys, unavailable-value placeholders, and views that do not match their change logs.
- **Evidence.** `dbt run` and `dbt test` pass on both targets against the local stack, with equal checksums afterwards **(measured)**.
  A transaction open across a whole backfill wins over the backfill rows, and a full re-snapshot is correct with transactions open while its slot was created **(measured)**.
  The offline fixture in `dbt/fixture/check.py` covers the same ranking without the stack.
- **`{{ columns }}`** is read from the warehouse at build time. Views may fix their column list when created, so `dbt run` follows every migration, and also the first appearance of `__source_snapshot` in a change log.
- **Views, not incremental tables.** Under 1 GB, recomputing is cheap and removes a scheduler and a class of state bugs. Switch a model to incremental if a query exceeds 5 seconds or MotherDuck compute passes 5 hours a month.

**Limits that follow from this ranking**

- The clock on the Debezium host must stay in sync, because arrival time decides between kinds.
- A `reset` marker must be inserted while holding a `SHARE` lock on the table.
  Otherwise the marker can hide a write from a transaction that was open when it was inserted **(inferred)**.
- A table must not be truncated during its backfill.
  If it happens, insert another `reset` marker and run the backfill again.
- Debezium must be restarted before a blocking snapshot signal is sent **(inferred from the Debezium source)**.
- An initial snapshot that is interrupted and restarted can leave rows for keys that were deleted in between **(inferred)**.
  The remedy is a full re-snapshot.

## 6. DDL handling

**Decision:** the sink applies additive changes, and CI blocks or flags the rest.
The alternative, running translated migrations against Iceberg from CI, was rejected because a migration has no fixed position relative to in-flight WAL, so it can land before or after the rows it describes.

| Change | What happens | Action |
|---|---|---|
| Add column, no default | Column added on the next changed row | CI flags it, so someone confirms the column may leave Postgres |
| Add column with default | Same, but Postgres does not rewrite existing rows, so older log rows read null until a backfill **(measured)** | Backfill |
| Rename column | New column added; old one stays and goes null [3] | Backfill, rebuild views |
| Drop column | Column stays, null for new rows [3] | Rebuild views |
| Widen type (`int` to `bigint`) | Applied automatically [3] | None |
| Incompatible type change | **The sink rejects it (measured)** and Debezium stops streaming; the wrapper stops the container and fails the cycle | CI blocks it: add a new column, backfill, drop the old one. If one gets through, [runbook section 7](runbook/cdc.md#7-recover-from-an-incompatible-type-change) recovers the table **(measured)** |
| Enum `ADD VALUE` | New string appears **(measured)** | None |
| Enum `RENAME VALUE` | No row events, so old rows keep the old label until a backfill **(measured)** | Backfill |
| Create table | Captured by default, but **no table is written after the next Debezium start until `pnpm cdc:setup` has run** **(measured)** | Run setup right after the migration, add a dbt model, reattach MotherDuck; CI blocks a new table with neither a model nor an exclusion |
| Truncate | Event dropped [2]; marker row written | None, unless a backfill of the table is running; see section 5 |
| Add or drop a primary key constraint | The view still groups by the old key | Update `primary_key` in the dbt model, rebuild views |
| Drop or rename a primary key column | As for any other column, and the view still groups by the old key | Update `primary_key` in the dbt model, rebuild views; after a rename, also backfill |
| Add generated column | Snapshots would read it but the stream would not | Add it to `column.exclude.list` |

**Backfill** means an incremental snapshot, triggered by a row in `cdc.signal`.
It re-reads the table while streaming continues.
Its rows have `__op = 'r'`, `__source_snapshot = 'incremental'`, and a null `__source_lsn` **(measured: 13 rows of `card`)**.
Their position relative to other rows therefore comes from arrival time.
Debezium does not support schema changes while one is running [1], so migrations wait for it to finish.
A backfill sent right after `ADD COLUMN`, with no write in between, sees the new column **(measured)**.

**Captured tables** are everything in `public` except `CDC_EXCLUDED_TABLES` in `cdc/config.env`, for both the pipeline and the CI check.

**Known limit of the CI check:** a key defined with `PRIMARY KEY USING INDEX` does not name its columns.
Any column drop or rename on that table therefore carries the `primary_key` action.

## 7. Failure recovery

| Failure | Recovery |
|---|---|
| Debezium crash | Restart. It replays from the last saved offset; duplicates are absorbed by the views. |
| Offset file or volume lost after the first completed drain | None. Debezium resumes from the slot **(measured)**. |
| Three failed or capped cycles in a row, counted from the connection to the source | Fix the cause, then run `pnpm cdc:resume` **(measured)**. |
| Sink stopped by a bad type change | The wrapper stops Debezium. Insert a reset marker under a `SHARE` lock, drop the Iceberg table, restart, backfill **(measured)**. That table's history is lost. |
| Slot lost, or WAL cap exceeded | Full re-snapshot, below. |
| Initial snapshot interrupted and restarted | Full re-snapshot, below, because keys deleted in between can remain **(inferred)**. The wrapper refuses to repeat the snapshot. |

**Full re-snapshot**, in this order:

1. Stop the pipeline, before inserting any marker.
2. Insert a reset marker for every table under `SHARE` locks.
3. Delete the offset file.
4. Drop the old slot, before restarting.
5. Move the wrapper state file aside, so the wrapper uses `snapshot.mode=initial` and accepts the missing slot.
6. Start the pipeline.

Tables look partly empty until the snapshot completes, which is acceptable here.
The runbook's commands for this procedure passed on the local stack **(measured)**.

Neon adds two ways to lose a slot, both recovered by the full re-snapshot:
- No `flush_lsn` progress for about 40 hours [6]. The forced daily drain prevents it, unless the local machine is off for that long.
- Restoring a branch deletes every slot on it [6].

## 8. Monitoring

The wrapper prints an alert and exits 1 when a cycle or `pnpm cdc:status` finds a problem.
In `daemon` mode it prints slot alerts and keeps running.
There is no metrics stack.
Source-side checks query Postgres, which would wake a suspended Neon compute.
In `drain` mode they therefore run only inside a cycle, while the compute is already up.
`pnpm cdc:status` never connects to Postgres, so it cannot wake Neon.

| Check | Side | Alert at |
|---|---|---|
| Newest fence row in each warehouse | Warehouse | `daemon`: over 15 minutes old. `drain`: the last drained fence is not visible |
| Last completed drain | Local state | Over 30 hours ago |
| Cycle hit its cap, failed, or died | Local state | Immediately |
| Pipeline halted | Local state | 3 failed cycles in a row |
| WAL retained by the slot (`pg_replication_slots`) | Source | 2 GB |
| Slot missing, or `wal_status` not `reserved` or `extended` | Source | Immediately |
| Debezium running without a wrapper | Local state | At the next wrapper run that takes the lock |
| Debezium not running | Local state | `daemon` only: immediately |
| Source columns missing from Iceberg, per table and warehouse | Local state and warehouse | A column is missing although a later row arrived, or a table with rows has no change log |
| R2 storage; Class A operations over the last 30 days | Cloud | 8 GB; 700,000 |

**Warehouse and R2 checks.** Only `pnpm cdc:status` runs the fence, column, and R2 checks.
`pnpm cdc:cycle` does not, so `status` needs its own schedule, for example daily.

- **Warehouses.** ClickHouse is read over HTTP, read-only.
  DuckDB or MotherDuck is read through the Python in `dbt/.venv`, which `uv sync --project dbt` creates.
- **Columns.** The check compares each change log with the table and column list that a completed cycle or the daemon saved in the state file.
  A missing column with no later row prints `Pending`, because nothing could have carried it to Iceberg yet.
- **R2.** With `CDC_CATALOG=basin`, the check reads Cloudflare's GraphQL Analytics API with `CDC_CLOUDFLARE_ANALYTICS_TOKEN`.
  `CDC_R2_MAX_STORAGE_GB` and `CDC_R2_MAX_CLASS_A_OPERATIONS` change the limits.
  It covers one bucket, while the free tier covers the whole account, and it does not support buckets with a jurisdiction.
- **Exit code.** A check that is not configured prints `Not run: ...` with the reason and does not change the exit code.
  A check that fails raises an alert, and `status` exits 1.
- **Evidence.** The fence and column checks were green in ClickHouse and DuckDB on the live stack, and both alerts fired against a deliberately wrong scratch state **(measured)**.
  Only unit tests cover the R2 check and the MotherDuck path.

## 9. Secrets

- Two Cloudflare API tokens limited to the one bucket: read-write for Debezium, read-only for the warehouses. Each needs both R2 storage and catalog permissions [5].
- A third Cloudflare token, `CDC_CLOUDFLARE_ANALYTICS_TOKEN`, has only the Account Analytics Read permission and serves the R2 usage check.
- Local secrets, including `MOTHERDUCK_TOKEN` for dbt, go in the gitignored `cdc/.env`, or in another `cdc/.env.*` file selected with `CDC_ENV_FILE`, never in `application.properties`. MotherDuck stores its R2 token as a MotherDuck secret.
- Debezium gets its own Postgres role.
  On Docker it needs no table ownership, because the setup script creates the publication as the owner **(measured)**; Neon is **OQ11**.
- For Neon, the env file also holds the direct host and that role's login, and a Neon API key for the gate.
  Neon's project-scoped keys carry Editor access, not read-only (**OQ9**).

## 10. Cost estimate

| Item | Expected use | Free allowance | Cost |
|---|---|---|---|
| R2 storage | 1 to 3 GB | 10 GB-month [12] | $0 |
| R2 Class A operations | See below | 1M/month [12] | $0 |
| Basin catalog operations | Under 100k | 1M/month [5] | $0 |
| Basin compaction | Under 5 GB | 10 GB and 1M objects/month [5] | $0 |
| MotherDuck Lite | Under 5 hours | 10 GB, 10 compute hours/month [13] | $0 |
| Neon compute woken by forced drains | About 3 hours a month **(inferred)** | Plan allowance, unchecked | Measured in M5 |
| Neon storage for retained WAL | Under 24 hours of WAL | Plan allowance, unchecked | Measured in M5 |

Class A operations are the tightest limit.
In `daemon` mode, five-minute commits give 8,640 windows a month.
A single-table commit measured 4 PUT, 2 HEAD, and 7 GET on the local store, against the 10 Class A operations assumed below **(measured, local catalog)**.
At an assumed 10 operations per table commit, each table that changes in *every* window uses about 86,000, so about 11 constantly busy tables would exhaust the allowance.
Only the heartbeat should be that busy; most tables change weekly.
Milestone 1 measures the real figure, and the first remedy is a 10-minute interval.
`drain` mode is cheaper: at most 4,320 cycles a month, and the gate skips every cycle with no source activity.

The Neon compute figure assumes one forced drain a day that would not otherwise have woken the compute, each costing the drain plus the suspend timeout.
Gated drains add nothing, because the compute was already awake.

R2 requires a payment card on file [5], so overages are billed, not blocked.

## 11. Test plan

**Harness.** The tests are in `cdc/test/`, and [`cdc/test/README.md`](../cdc/test/README.md) describes them.
`pnpm cdc:test list|all|<names>` runs them against the local Docker stack.

**Method.** Each test drives the wrapper commands, drains, and compares Postgres with the current-state views in both warehouses.
`pnpm cdc:compare` runs only the comparison, for every captured table and column.
It compares row counts and one SHA-256 checksum over all sorted rows of each table.
Timestamps are normalised to microseconds, numerics lose trailing zeros, and arrays become JSON.
ClickHouse reads a null array as `[]`; the tool tolerates this for ClickHouse only, and DuckDB must match exactly.

| # | Test | Pass condition, beyond matching counts and checksums |
|---|---|---|
| 1a | Add column with and without default, rename, drop, widen, incompatible change | Behaves as section 6 says; the incompatible change is recovered by runbook |
| 1b | Enum `ADD VALUE`, then use it; `RENAME VALUE` | New value in both warehouses with no intervention; rename correct after backfill |
| 2 | Create table; truncate, then insert | New table visible in both; no pre-truncate rows remain |
| 3 | Insert, update, delete, change primary key; update beside a large jsonb; five updates to one row in one transaction; explicit null in a column with a default | No placeholder value anywhere; last update wins; null stays null |
| 4 | `docker kill` Debezium mid-batch, 10 times | Duplicates may exist in the log, none in the views |
| 5 | Stop Debezium for an hour under load | WAL growth and catch-up time recorded; catch-up under 15 minutes |
| 6 | Replay the weekly Scryfall ingest in its 500-card batches | Caught up within 15 minutes; operations and storage recorded |
| 7 | `drain` mode against Docker: 20 cycles under a running writer, including cycles with no changes | Every cycle exits by itself; each fence row is in both warehouses once its cycle ends; no cycle hits the cap |
| 8 | Neon scale to zero: leave the app idle past the suspend timeout with the schedule on | Compute suspends; gated cycles do not wake it; the next app write is in both warehouses within 10 minutes |
| 9 | Neon slot survival: no app activity for 48 hours, forced drains only | Slot still exists and streaming resumes without a re-snapshot |

Tests 1 to 7 run against Docker.
Tests 8 and 9 need Neon and run in milestone 5; the harness reports them as `SKIPPED`.

**Results on the local Docker stack, 2026-12-25, `pnpm cdc:test all` (measured)**

| # | Harness test | Result |
|---|---|---|
| 1a | `1a-schema-changes` | Pass: add column with and without default, rename, drop, widen, and a new primary key. |
| 1a | `1a-incompatible-type` | Pass. The sink rejects the change, and runbook section 7 recovers the table. |
| 1a | `1a-live-backfill` | Pass. A backfill sent right after `ADD COLUMN`, with no write in between, sees the column. |
| 1b | `1b-enum` | Pass. `ADD VALUE` needs nothing; `RENAME VALUE` is correct after a backfill. |
| 2 | `2-create-table`, `2-truncate` | Pass. |
| 3 | `3-row-changes` | Pass on all 14 public tables, including a primary key change and a null over a default. |
| 3 | `3-toast`, `3-transaction-order` | Pass. |
| 4 | `4-crash` | Pass. After 10 SIGKILLs under a writer, the change log held 928 duplicate rows out of 10,085, and the views held none. |
| 5 | `5-outage` | Pass. 36,000 changes and 58 MB of WAL were caught up in 35 seconds. The test writes an hour's volume at once; it does not wait an hour. |
| 6 | `6-ingest` | Pass. 20,000 cards and 60,000 printings took 39 seconds per pass. The rows are synthetic, so this is not a storage estimate. |
| 7 | `7-drain-cycles` | Pass. 20 cycles took 20 to 29 seconds each. |
| 8, 9 | `8-neon-scale-to-zero`, `9-neon-slot-survival` | Pending: skipped, because they need Neon. |

The harness also covers recovery:

| Harness test | Result |
|---|---|
| `halt-resume` | Pass. Three failures halt the pipeline, a fourth cycle is refused, and `pnpm cdc:resume` recovers it. |
| `in-flight-backfill` | Pass. A transaction open across a whole backfill wins. |
| `lost-offset`, `orphan` | Pass. |
| `resnapshot` | Pass. It runs the literal commands of runbook section 8, with transactions open while the slot was created. |
| `cloud-catalog` | Pending: skipped, because it needs Basin and MotherDuck. |

## 12. Milestones

1. **One table end to end, no dbt.** `card` goes from Postgres to R2 and is read by ClickHouse and MotherDuck. It covers jsonb, arrays, an enum, and timestamps; add `printing` for decimals. Exit: an insert, update, and delete are visible in both, types match section 4, and operations per commit are measured. **Stop and reassess if the sink cannot write to R2 or ClickHouse cannot read it.**
2. **Current state.** Macro, markers, and views for those two tables in both warehouses. Exit: tests 3 and 4 pass.
3. **DDL.** CI migration check and backfill runbook. Exit: tests 1 and 2 pass.
4. **All tables and load.** Monitoring script. Exit: tests 5 and 6 pass, and a week runs inside the free tier.
5. **Drain mode and Neon.** The wrapper, the gate, and the source profiles. Steps, in order:
   1. Test 7 passes against Docker.
   2. Rehearse on a throwaway Neon project with `CDC_INSTANCE=rehearsal`: settle OQ7 and OQ8 and run tests 8 and 9 there. This costs nothing and comes before the irreversible step.
   3. Production checklist, each item confirmed by hand:
      - Get the owner's explicit go-ahead: enabling logical replication is irreversible, applies to the whole project, restarts every compute, and drops every connection [6].
      - Leave `CDC_INSTANCE` unset.
      - Select Basin with `CDC_CATALOG=basin` and its URI, warehouse, and tokens.
      - Pick a quiet window, then enable logical replication.
      - Run the source setup script, which also creates the Debezium role.
   4. First run against production, carrying the initial snapshot, with a 2-hour cap.
   5. Tests 8 and 9 pass against production, and a week of Neon compute and storage is recorded.

   Rollback after step 3 is partial: drop the slot, publication, role, triggers, and `cdc` schema, and reset replica identity. `wal_level=logical` stays for the life of the project.

## 13. Open questions

| # | Question | Settled by |
|---|---|---|
| OQ1 | **Still open; the local catalog has no authentication.** Do the sink and ClickHouse authenticate to Basin? Cloudflare's Spark example needs only `uri`, `warehouse`, and `token` [5], and the sink passes such properties through, but I found no report of either combination. The minimum ClickHouse version for R2 is also undocumented. | M1 |
| OQ2 | Exact MotherDuck types, especially lists and `timestamptz`. Settled for local DuckDB only; see section 4. | First MotherDuck run |
| OQ3 | Settled: an incremental snapshot sees a column that was added right before it, with no write in between **(measured)**. | Done |
| OQ4 | Settled: `r` rows from incremental snapshots carry a null LSN **(measured)**, so arrival time orders them against streamed rows. A transaction open across a whole backfill wins **(measured)**. | Done |
| OQ5 | Does Basin throttle or conflict when compaction overlaps a commit? | M4 |
| OQ6 | Which Postgres version does the production Neon project run, and does anything in section 3 differ on it? | M5 |
| OQ7 | The endpoint API returns `last_active` and `current_state`, and the gate uses `last_active`. Still unverified: does that call wake the compute, how quickly does `last_active` update, and does Debezium's own connection count as activity? The gate assumes that it does, and compares against the end of the last drain with a margin, so that a cycle does not trigger the next. The slot peek narrows the gap this leaves, as section 2 describes, but does not close it. If the connection does not count, the margin can go. | M5, throwaway project |
| OQ8 | Does a slot survive a compute suspended for longer than 40 hours? If yes, the forced daily drain can go. | M5, throwaway project |
| OQ9 | Settled: Neon offers project-scoped keys, but they carry Editor access, not read-only. | Done |
| OQ10 | How much WAL can a Neon slot retain, and how is it billed? The docs give no cap [6]. | M5 |
| OQ11 | Which privileges does the Debezium role need on Neon? On Docker it needs no table ownership, because the setup script creates the publication as the owner **(measured)**. | M5, throwaway project |

## Sources

1. Debezium Postgres connector: https://debezium.io/documentation/reference/stable/connectors/postgresql.html
2. `ExtractNewRecordState` and `AbstractExtractRecordStrategy`, tag v3.7.0.Final: https://github.com/debezium/debezium/tree/v3.7.0.Final/debezium-connect-plugins/src/main/java/io/debezium/transforms
3. Iceberg sink docs, releases, and issues: https://github.com/memiiso/debezium-server-iceberg
4. ClickHouse 26.12 changelog (#135544, #136149): https://github.com/ClickHouse/ClickHouse/blob/master/CHANGELOG.md
5. Basin Catalog, with its pricing, maintenance, and Spark pages: https://developers.cloudflare.com/basin-catalog/
6. Neon logical replication: https://neon.com/docs/guides/logical-replication-neon
7. ClickHouse Iceberg engine: https://clickhouse.com/docs/engines/table-engines/integrations/iceberg
8. MotherDuck version support: https://motherduck.com/docs/troubleshooting/version-lifecycle-schedules/
9. MotherDuck Iceberg: https://motherduck.com/docs/integrations/file-formats/apache-iceberg/
10. ClickHouse `DataLakeCatalog`: https://clickhouse.com/docs/engines/database-engines/datalakecatalog
11. Sink type conversion, `StructSchemaConverter.java`, tag 1.3.0.Final, in the repository at [3]
12. R2 pricing: https://developers.cloudflare.com/r2/pricing/
13. MotherDuck pricing: https://motherduck.com/product/pricing/
