# Maindeck CDC

This stack streams Postgres changes into append-only Iceberg tables with Debezium Server, and reads them with ClickHouse and DuckDB.
Operating procedures are in [`docs/runbook/cdc.md`](../../docs/runbook/cdc.md).

## Layout

| Path | Contents |
| --- | --- |
| `bin/` | Entry points: the wrapper (`run.ts`) and the migration check for CI |
| `docker-compose.yml` | The local stack and the Debezium container |
| `debezium/`, `clickhouse/`, `sql/` | Configuration and scripts for Debezium, the ClickHouse lake database, and the source database |
| `e2e/` | End-to-end tests, one file per behavior, and their runner in `e2e/harness/` |
| `config.env`, `.env.example` | Committed settings, and the template for the gitignored `.env` files |
| `pyproject.toml` | The Python environment for the DuckDB and MotherDuck status checks |

The logic that these entry points call is in `src/`, with its unit tests.
The clients for Neon, ClickHouse, DuckDB and MotherDuck, and R2 are in `packages/adapters/`.
The dbt project that reads the change logs is in `dbt/` at the repository root.

## Start From Nothing

Run every command from the repository root.
`pnpm cdc:setup` needs `psql` on the host.

```bash
cp apps/cdc/.env.example apps/cdc/.env
docker compose -f apps/cdc/docker-compose.yml up -d --wait
DATABASE_URL=postgresql://maindeck:maindeck@localhost:5433/maindeck_cdc pnpm db:migrate:deploy
pnpm cdc:setup
```

`up` starts Postgres, MinIO, the catalog and ClickHouse.
It does not start Debezium.
`pnpm cdc:setup` applies `sql/source-setup.sql` and is safe to repeat.
Run it again right after a migration that adds a table.

Stream until you press Ctrl-C:

```bash
pnpm cdc:daemon
```

Or run one drain cycle, which starts Debezium, waits until every change so far has been committed, and stops it:

```bash
CDC_MODE=drain pnpm cdc:cycle
```

The Docker source defaults to `CDC_MODE=daemon`, so `pnpm cdc:cycle` fails without `CDC_MODE=drain`.

Two more commands help when something goes wrong:

- `pnpm cdc:status` prints the wrapper state, checks that the warehouses are up to date, and exits 1 if there is an alert.
  It never connects to Postgres.
  Its DuckDB check needs `uv sync --project apps/cdc` once.
- `pnpm cdc:resume` lets cycles run again after three failed or capped cycles in a row have halted them.
  Only failures after the wrapper has connected to the source count.

To debug Debezium without the wrapper:

```bash
docker compose -f apps/cdc/docker-compose.yml up -d debezium
docker compose -f apps/cdc/docker-compose.yml stop debezium
```

- Stop it before you use the wrapper again.
  Otherwise the next `cdc:cycle`, `cdc:daemon`, or `cdc:resume` stops it, prints an alert, continues, and exits 1.
- Changes appear in Iceberg within 5 minutes in `daemon` mode.
  The wrapper sets this wait itself, so `CDC_MAX_WAIT_MS` applies only when you start Debezium directly.
- An Iceberg table appears once its source table has a row.

To delete the stack and all its data:

```bash
docker compose -f apps/cdc/docker-compose.yml --profile debezium down -v
mv ~/.local/state/maindeck-cdc/state-docker.json ~/.local/state/maindeck-cdc/state-docker.json.bak
```

The wrapper state is outside Docker.
If you leave it in place, the wrapper refuses to start on a new stack, because the slot it has seen is missing.

## Test the Pipeline

```bash
pnpm cdc:test list   # every test and what it proves
pnpm cdc:test all    # run them all on the local stack
pnpm cdc:compare     # compare Postgres with the views in both warehouses
```

The tests change data and kill Debezium, so read [`e2e/README.md`](e2e/README.md) first.
`pnpm cdc:compare` covers every captured table and column; run `CDC_MODE=drain pnpm cdc:cycle` before it.

## Services

| Service | Host address | Login |
|---|---|---|
| `postgres` | `localhost:5433`, database `maindeck_cdc` | `maindeck` / `maindeck` |
| `minio` | `localhost:9000` | `maindeck` / `maindeck-local` |
| `catalog` | `localhost:8181` | None |
| `clickhouse` | `localhost:8123` | `maindeck` / `maindeck` |
| `debezium` | None | None |

- **`minio` runs `pgsty/silo`**, a maintained MinIO fork, because the official MinIO images can no longer be pulled.
- **`catalog` runs `apache/iceberg-rest-fixture`**, because Apache maintains it, it is one container, and it speaks the same REST protocol as Cloudflare Basin.
  It has no authentication and does not vend credentials, so it does not prove that Basin login works.
- **`clickhouse` uses the `-ubuntu` tag**, because the default image has no shell to run the init script.
- **`debezium` is published for amd64 only**, so it runs under emulation on Apple silicon.

## Read the Change Log

A table is named `<schema>_<table>` inside the namespace `maindeck_<source>`, for example `maindeck_docker.public_card`.
If `CDC_INSTANCE` is set, the namespace is `maindeck_<source>_<instance>`.

ClickHouse treats the namespace and table as one name:

```bash
docker compose -f apps/cdc/docker-compose.yml exec clickhouse \
  clickhouse-client --user maindeck --password maindeck \
  --query 'SELECT id, name, __op, __source_lsn FROM raw.`maindeck_docker.public_card` ORDER BY __source_lsn'
```

DuckDB on the host:

```sql
INSTALL iceberg;
LOAD iceberg;
CREATE SECRET (TYPE s3, KEY_ID 'maindeck', SECRET 'maindeck-local', ENDPOINT 'localhost:9000', URL_STYLE 'path', USE_SSL false, REGION 'us-east-1');
ATTACH 's3://warehouse/' AS iceberg (TYPE iceberg, ENDPOINT 'http://localhost:8181', AUTHORIZATION_TYPE 'none');
SELECT id, name, __op, __source_lsn FROM raw.maindeck_docker.public_card ORDER BY __source_lsn;
```

- ClickHouse reads a null array as an empty array, and DuckDB reads it as null.
  `pnpm cdc:compare` tolerates this for ClickHouse only.
- Backfill rows have `__source_snapshot = 'incremental'` and a null `__source_lsn`, so do not use the LSN alone to find the current row.
  The `stg_*` views in the top-level `dbt` project do this correctly.

## Configuration

`.env.example` documents every variable in the env file.
The wrapper reads `apps/cdc/.env`, or the file named in `CDC_ENV_FILE`, for example `CDC_ENV_FILE=apps/cdc/.env.neon pnpm cdc:status`.
Every `apps/cdc/.env.*` file except `.env.example` is gitignored.
Direct `docker compose` commands ignore `CDC_ENV_FILE`; pass `--env-file <file>` before `-f` instead.

`config.env` holds `CDC_EXCLUDED_TABLES`, the only list of tables that are not captured.
Every other table in `public` is captured.

- `CDC_INSTANCE` is optional and is added as `_<instance>` to the slot, publication, offset file, namespace, and state file.
  Use it to keep a rehearsal apart from production, which runs with it unset.
- For Neon, the wrapper state records the project and endpoint ids, and the wrapper refuses to use that state with any others.
- With `CDC_SOURCE=neon`, the wrapper requires `CDC_CATALOG=basin` and rejects `CDC_WRAPPER_HOST` and `CDC_WRAPPER_PORT`.
  For a rehearsal only, `CDC_ALLOW_NEON_LOCAL_CATALOG=true` permits the local catalog.
- `ingest_lock` and `ingest_checkpoint` are excluded because they hold temporary job state with no analytic value.
- If a new table is captured but missing from the publication, Debezium fails the next time it starts.
  It then retries forever and writes nothing for any table, while its health check still reports `UP`.
  Run `pnpm cdc:setup` to fix it.

### Switch the Catalog to Cloudflare Basin

This path is configured but has not been tested.

1. Set `CDC_CATALOG=basin`, `CDC_CATALOG_URI`, `CDC_CATALOG_WAREHOUSE`, `CDC_CATALOG_TOKEN` and `CDC_CATALOG_READ_TOKEN` in `apps/cdc/.env`.
   If you use another env file, set them there and add `--env-file <file>` to the commands below.
   The URI must be https and the warehouse must not start with `s3://`; the wrapper and the container start scripts reject anything else, on any source.
2. Recreate ClickHouse and its catalog database:

   ```bash
   docker compose -f apps/cdc/docker-compose.yml up -d clickhouse
   docker compose -f apps/cdc/docker-compose.yml exec clickhouse /docker-entrypoint-initdb.d/create-iceberg-database.sh
   ```

3. If this source has streamed before, do a [full re-snapshot](../../docs/runbook/cdc.md#8-full-re-snapshot), because the old offsets describe the other catalog.
4. To read Basin from MotherDuck, follow [Attach Basin in MotherDuck](../../docs/runbook/cdc.md#attach-basin-in-motherduck).
5. To let `pnpm cdc:status` check R2 storage and Class A operations, set `CDC_CLOUDFLARE_ANALYTICS_TOKEN` to a token with the Account Analytics Read permission.

## Watch for Hidden Failures

The Debezium container keeps running, and can keep reporting healthy, while it writes nothing.
The wrapper detects when Debezium has stopped streaming after a sink failure, stops the container, and fails the cycle or the daemon.
If you start Debezium with `docker compose` instead of the wrapper, a stopped engine leaves the container running with the status `unhealthy`.
Do not trust the container state: run `pnpm cdc:status`, which compares the newest `cdc.heartbeat` row in each warehouse with the last one the wrapper recorded.
Schedule it separately, because `pnpm cdc:cycle` does not run that check.
