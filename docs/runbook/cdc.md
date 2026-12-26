# CDC Operations Runbook

Reference for the operator.
Each section is terse by design.

**Rehearsed on the local Docker stack only (measured):** setup, the wrapper commands, the halt and resume, the view rebuild, a backfill, a new table, the recovery from an incompatible type change, and the full re-snapshot.
The [end-to-end tests](../../apps/cdc/e2e/README.md) cover them, and take some commands of sections 7 and 8 from this file, so run those tests after you edit either section.
The commands that drop Iceberg tables ran against the local catalog only **(measured)**.
**Not yet rehearsed:** anything on Neon, Basin, or MotherDuck, the recovery after a branch restore, and loading the LaunchAgent.

## Contents

1. [Before You Start](#1-before-you-start)
2. [Read the Migration Check](#2-read-the-migration-check)
3. [Stop and Start the Pipeline](#3-stop-and-start-the-pipeline)
4. [Rebuild the Views](#4-rebuild-the-views)
5. [Backfill a Table](#5-backfill-a-table)
6. [Add a New Table](#6-add-a-new-table)
7. [Recover From an Incompatible Type Change](#7-recover-from-an-incompatible-type-change)
8. [Full Re-snapshot](#8-full-re-snapshot)
9. [Lost Slot on Neon](#9-lost-slot-on-neon)
10. [Enable Production Neon](#10-enable-production-neon)
11. [Roll Back Production Neon](#11-roll-back-production-neon)

---

## 1. Before You Start

Replace `<source>` with `docker` or `neon` in every command.
If `CDC_INSTANCE` is set, add `_` and its value: with `CDC_SOURCE=neon` and `CDC_INSTANCE=rehearsal`, `<source>` is `neon_rehearsal`.
Production runs with `CDC_INSTANCE` unset.
Run shell commands from the repository root.
Run SQL on the source database as the admin role, over the direct connection.

The wrapper reads `apps/cdc/.env`.
To use another file, set `CDC_ENV_FILE` for each command, for example:

```bash
CDC_ENV_FILE=apps/cdc/.env.neon pnpm cdc:status
```

- Variables already set in the shell override the file.
- Every `apps/cdc/.env.*` file except `apps/cdc/.env.example` is gitignored.
- Direct `docker compose` commands ignore `CDC_ENV_FILE`; pass `--env-file <file>` before `-f` instead.
- Docker Compose fills any variable that the chosen file leaves out from `apps/cdc/.env`, so set every catalog variable in the chosen file.

| Item | Name |
|---|---|
| Replication slot | `maindeck_cdc_<source>` |
| Publication | `maindeck_cdc_<source>` |
| Iceberg namespace | `maindeck_<source>` |
| Iceberg table | `public_<table>` |
| Offset file | `/debezium/data/offsets-<source>.dat` on the `debezium_data` volume |
| Wrapper state | `~/.local/state/maindeck-cdc/state-<source>.json`, unless `CDC_STATE_DIR` is set |
| Wrapper locks | `debezium.lock.<uuid>` in the same directory, one per running process, shared by all sources and instances |
| Change logs in each warehouse | Database `raw`, unless `CDC_CLICKHOUSE_LAKE_DATABASE` or `CDC_DUCKDB_LAKE_DATABASE` is set |
| dbt schema for the staging views | `staging`, unless `DBT_SCHEMA` is set |

The Neon state file also records the Neon project and endpoint ids.
Every command that reads the state refuses to run if they differ from the configuration.

- For a different database, set `CDC_INSTANCE` to a new name.
- For the same database behind a new endpoint, update `neon` in the state file.

| Command | Use |
|---|---|
| `pnpm cdc:setup` | Apply `apps/cdc/sql/source-setup.sql`; safe to repeat; needs `CDC_ADMIN_USER` and `CDC_ADMIN_PASSWORD` |
| `pnpm cdc:cycle` | Run one drain cycle; needs `CDC_MODE=drain`, which is the default only for `neon` |
| `pnpm cdc:daemon` | Stream until stopped; needs `CDC_MODE=daemon`, which is the default only for `docker` |
| `pnpm cdc:resume` | Clear the failure count after a halt |
| `pnpm cdc:status` | Print the wrapper state, check the warehouses and R2 usage, and exit 1 on any alert; it never connects to Postgres, so it cannot wake Neon |

`pnpm cdc:status` checks that the newest fence and every source column have reached each warehouse, and that R2 usage is within its limits.
The wrapper raises these alerts.
Source-side checks run only inside a cycle or the daemon; `pnpm cdc:status` runs the warehouse and R2 checks.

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

- The DuckDB and MotherDuck checks need the Python environment in `apps/cdc/`: run `uv sync --project apps/cdc` once.
- The R2 check runs only with `CDC_CATALOG=basin`, and needs `CDC_CLOUDFLARE_ANALYTICS_TOKEN` with the Account Analytics Read permission.
- `Not run: ...` means that a check is not configured, and does not change the exit code.
- `Pending: ...` means that no later row has arrived that could carry a new column, or that a table is empty.
- `pnpm cdc:cycle` does not run these checks, so [schedule `status` separately](#schedule-the-status-check).

- A **reset marker** is a row in `cdc.table_event` that makes the views ignore every earlier change to that table.
  The truncate trigger inserts its own; insert any other one under a `SHARE` lock, as sections 5, 7, and 8 show.
- Keep the clock on the Debezium host in sync, because the views use arrival time to order backfill rows against streamed rows.
- `CDC_EXCLUDED_TABLES` in `apps/cdc/config.env` is the only list of tables that are not captured.

---

## 2. Read the Migration Check

The `migrate:check` CI job checks each migration that a pull request adds or edits.
It runs the `migrate:check` script of every package that defines one; this check is the one in `apps/cdc`.
It prints an action for every finding that is not a pass.

| Result | CI | What to do |
|---|---|---|
| Block | Fails | Change the migration as the printed action says: usually add a new column, backfill it, then drop the old one |
| Flag | Passes | Follow the printed action after the migration deploys |
| Unclassified | Fails | Decide how the pipeline handles the statement, then extend `apps/cdc/src/migration-check.ts` |

To run it locally:

```bash
node apps/cdc/bin/check-migrations.ts origin/main
```

- Captured tables are everything in `public` except `CDC_EXCLUDED_TABLES` in `apps/cdc/config.env`.
- Adding or dropping a primary key constraint is flagged: update `primary_key` in the table's dbt model, then [rebuild the views](#4-rebuild-the-views).
- Dropping or renaming a primary key column prints the same `primary_key` action, and a rename also needs a [backfill](#5-backfill-a-table).
- A key defined with `PRIMARY KEY USING INDEX` does not name its columns, so any column drop or rename on that table prints the `primary_key` action.
  Follow it only if the column is part of the key.
- Do not deploy a migration while a backfill is running, because Debezium does not support schema changes during an incremental snapshot.

---

## 3. Stop and Start the Pipeline

To stop it:

1. In `drain` mode, [turn off the schedule](#schedule-the-drain-cycle) if it is on.
2. In `daemon` mode, press Ctrl-C in the terminal that runs `pnpm cdc:daemon`.
3. Wait for any running cycle to finish.
4. Confirm that Debezium is not listed as running:

```bash
docker compose -f apps/cdc/docker-compose.yml --profile debezium ps
```

To start it:

- In `drain` mode, run `pnpm cdc:cycle` (with `CDC_MODE=drain` on Docker), then [turn on the schedule](#schedule-the-drain-cycle) again.
- In `daemon` mode, run `pnpm cdc:daemon`.

Notes:

- Do not start Debezium with `docker compose` directly.
  The next `cdc:cycle`, `cdc:daemon`, or `cdc:resume` stops it, prints an alert, continues, and exits 1.
- Only one wrapper process runs at a time on a machine, across all sources and instances, because there is one Debezium container.
  Two simultaneous starts may both back off; run the command again.
- Do not leave the Neon pipeline stopped for long, because Neon removes a slot after about 40 hours without progress.

### Schedule the Drain Cycle

Use a launchd LaunchAgent, not `crontab`: it runs in the login session, where Docker Desktop runs, and it runs a missed cycle once on wake, while cron skips it (`man launchd.plist`).
The property list passes `plutil -lint`, but the job has never been loaded **(not run)**.

Create the job once, from the root of a permanent checkout and not a temporary worktree:

```bash
mkdir -p ~/Library/LaunchAgents
cat > ~/Library/LaunchAgents/com.maindeck.cdc.plist <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>com.maindeck.cdc</string>
  <key>WorkingDirectory</key>
  <string>$PWD</string>
  <key>ProgramArguments</key>
  <array>
    <string>/opt/homebrew/bin/pnpm</string>
    <string>cdc:cycle</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key>
    <string>/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin</string>
    <key>CDC_ENV_FILE</key>
    <string>$PWD/apps/cdc/.env.neon</string>
  </dict>
  <key>StartCalendarInterval</key>
  <array>
    <dict><key>Minute</key><integer>0</integer></dict>
    <dict><key>Minute</key><integer>10</integer></dict>
    <dict><key>Minute</key><integer>20</integer></dict>
    <dict><key>Minute</key><integer>30</integer></dict>
    <dict><key>Minute</key><integer>40</integer></dict>
    <dict><key>Minute</key><integer>50</integer></dict>
  </array>
  <key>StandardOutPath</key>
  <string>$HOME/Library/Logs/maindeck-cdc.log</string>
  <key>StandardErrorPath</key>
  <string>$HOME/Library/Logs/maindeck-cdc.log</string>
  <key>ExitTimeOut</key>
  <integer>120</integer>
</dict>
</plist>
EOF
plutil -lint ~/Library/LaunchAgents/com.maindeck.cdc.plist
```

- Creating the file does not start the job, but macOS loads it at the next login unless it is disabled.
  Run the turn-off commands below right away if you are not ready to start.
- `/opt/homebrew/bin` must stay first in `PATH`, because `/usr/local/bin/node` on this machine is version 20 and the project needs 22 or later **(measured)**.
- For the Docker source, change the env file path and add `CDC_MODE` with the value `drain` under `EnvironmentVariables`.

Turn on the schedule:

```bash
launchctl enable gui/$(id -u)/com.maindeck.cdc
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.maindeck.cdc.plist
```

Run a cycle now, then check the result and the log:

```bash
launchctl kickstart gui/$(id -u)/com.maindeck.cdc
launchctl print gui/$(id -u)/com.maindeck.cdc | grep -E 'state|last exit code'
tail -n 50 ~/Library/Logs/maindeck-cdc.log
```

Turn off the schedule:

```bash
launchctl disable gui/$(id -u)/com.maindeck.cdc
launchctl bootout gui/$(id -u)/com.maindeck.cdc
launchctl print gui/$(id -u)/com.maindeck.cdc
```

- The last command must report that it could not find the service.
- `bootout` alone is not enough, because the job would load again at the next login.
- `bootout` sends `SIGTERM` to a cycle that is running, so wait for the cycle to finish first.
  `pnpm` passes the signal on and waits **(measured with a stand-in script)**; the wrapper then stops Debezium, and `ExitTimeOut` leaves it 120 seconds.

Conditions:

- Docker Desktop must be running, so set it to start at sign-in; otherwise every cycle that drains fails.
- Nothing runs while the Mac sleeps or no one is logged in.
- The wrapper lock already prevents overlap with a cycle you start by hand.

To rotate the log at 10 MB and keep five old files, add a `newsyslog` rule, which needs `sudo`:

```bash
echo "$HOME/Library/Logs/maindeck-cdc.log $(id -un):staff 644 5 10240 * N" | sudo tee /etc/newsyslog.d/maindeck-cdc.conf
sudo newsyslog -nv -f /etc/newsyslog.d/maindeck-cdc.conf
```

- The second command is a dry run that prints what it would do.
- The same rule format rotated a scratch file **(measured)**; the rule itself is not installed.
- A running cycle keeps writing to the renamed file, and the next cycle opens the new one.

### Schedule the Status Check

Run `pnpm cdc:status` once a day as a second LaunchAgent, because the drain cycle does not check the warehouses or R2.
**Not run.**

- Copy the property list above to a new file, and change only the label, the command (`cdc:status`), and the interval (one `StartCalendarInterval` entry with an `Hour` and a `Minute`).
- Turn it on and off with the same `launchctl` commands, using the new label and file.
- Run `uv sync --project apps/cdc` in the same checkout first.
- It writes to the same log.
  An exit code of 1 means that the log has an alert; nothing sends a notification.
- It does not take the wrapper lock, so it can run beside a cycle.

### Resume a Halted Pipeline

After three failed or capped cycles in a row, `pnpm cdc:cycle` exits 1 without starting Debezium.
It stays halted until you resume it.

1. Read the last error:

   ```bash
   pnpm cdc:status
   ```

2. Fix the cause.
3. Clear the failure count:

   ```bash
   pnpm cdc:resume
   ```

4. Run `pnpm cdc:cycle` and confirm that it completes.

- A completed drain resets the count, and a gate skip leaves it unchanged.
- Only failures after the wrapper has connected to the source count, and a cycle that is killed after that point also counts.
- Gate, Neon API, and connection failures appear in `lastAttempt` but do not count, so an offline laptop does not halt the pipeline.
- **Known limit:** a connection attempt that wakes Neon and then fails does not count, so it can repeat at every scheduled run.
- On Neon, a halt also stops the forced daily drain, so resume before the 40-hour slot limit.
- `pnpm cdc:resume` exits 1 and changes nothing if another wrapper process is running.
- The halt, the refused fourth cycle, and the recovery passed on the local stack **(measured)**.

---

## 4. Rebuild the Views

Run this after every migration that changes a captured table, once the change has reached Iceberg.
The views fix their column list when they are created.
Run it too once `__source_snapshot` first appears in a change log, because until then that table's view ignores backfill rows.

```bash
cd dbt
uv run dbt run --target duckdb
uv run dbt run --target clickhouse
uv run dbt test --target duckdb
uv run dbt test --target clickhouse
```

- Load the variables that `dbt/profiles.yml` reads first.
- Set `CDC_ICEBERG_NAMESPACE` to the namespace to read, for example `maindeck_neon`.
  dbt fails without it, so that a run never reads another pipeline's change logs by default.
- The views are named `stg_<table>` and read the change logs through the dbt source `raw`, declared in `dbt/models/staging/_sources.yml`.
- An added column reaches Iceberg only when a row in that table next changes, or when a backfill runs.
- dbt fails until `cdc.table_event` has a change log, which needs at least one row in that table.
  `pnpm cdc:setup` inserts a `bootstrap` row if the table is empty.

---

## 5. Backfill a Table

A backfill is an incremental snapshot.
It re-reads the table while streaming continues.

Use it after:

- Adding a column with a default.
- Renaming a column.
- Renaming an enum value.
- Adding a new table.

Steps:

1. Confirm that the migration has deployed and that no other migration is about to.
2. Record the current time on the source:

   ```sql
   SELECT now();
   ```

3. Send the signal, with one entry in `data-collections` per table:

   ```sql
   INSERT INTO cdc.signal (id, type, data)
   VALUES (
     gen_random_uuid()::text,
     'execute-snapshot',
     '{"data-collections": ["public.<table>"], "type": "incremental"}'
   );
   ```

4. Keep Debezium running until the snapshot finishes.
   - In `daemon` mode, leave it running.
   - In `drain` mode, a cycle can stop before the snapshot finishes, because it only waits for its own fence.
   - To avoid that, stop the pipeline and run `CDC_MODE=daemon pnpm cdc:daemon` until the backfill is done.
   - On Neon, this keeps the compute awake for as long as it runs.
5. Check the change log in a warehouse.
   Every current primary key should have a row where `__source_snapshot = 'incremental'` and `__ts_ms` is later than the time from step 2, unless the row was changed after the signal.
   Do not check `__source_lsn`, because it is null on backfill rows **(measured)**.
6. [Rebuild the views](#4-rebuild-the-views).
7. Return to the normal mode if you changed it in step 4.

Do not truncate a table during its backfill.
If it happens, insert another reset marker, then run the backfill again from step 2:

```sql
BEGIN;
SET LOCAL lock_timeout = '10s';
LOCK TABLE public.<table> IN SHARE MODE;
INSERT INTO cdc.table_event (table_name, kind) VALUES ('<table>', 'reset');
COMMIT;
```

- The lock waits for open writes to finish, so none of them straddles the marker.
- Writes to the table wait until `COMMIT`.
- If the lock times out, run `ROLLBACK;` and try again.

Notes:

- A backfill sent right after `ADD COLUMN` sees the new column, even with no write in between **(measured)**.
- A transaction that stays open across the whole backfill wins over the backfill rows **(measured)**.
- Whether an interrupted snapshot resumes in the next cycle has not been tested here.

---

## 6. Add a New Table

A new table in `public` is captured by default, but no events arrive until the setup script adds it to the publication.

1. Decide whether the table may leave Postgres.
   If it holds credentials, sessions, or other data that must stay, add it to `CDC_EXCLUDED_TABLES` in `apps/cdc/config.env`, deploy the migration, run `pnpm cdc:setup`, and stop here.
   CI blocks a migration that creates a table with neither an exclusion nor the model in step 2.
2. Add a dbt model named `stg_<table>.sql` with the table's primary key in `dbt/models/staging/`, following an existing model, and add its change log `public_<table>` to `dbt/models/staging/_sources.yml`.
3. Deploy the migration.
4. [Stop the pipeline](#3-stop-and-start-the-pipeline).
5. Run the setup script, which sets `REPLICA IDENTITY FULL`, adds the truncate trigger, grants access, and updates the publication:

   ```bash
   pnpm cdc:setup
   ```

6. Confirm that the output lists the table.
7. [Start the pipeline](#3-stop-and-start-the-pipeline).
8. [Backfill the table](#5-backfill-a-table), because rows written before step 5 were not captured.
9. Reattach the Iceberg database in MotherDuck with `DETACH` and `ATTACH`, or open a new connection.
10. [Rebuild the views](#4-rebuild-the-views).

- Do steps 3 to 5 without a pause.
  If Debezium starts between the migration and the setup script, it writes nothing for any table **(measured)**, and the cycle runs until its cap.
- If three cycles failed before you ran the setup script, [resume the pipeline](#resume-a-halted-pipeline).
- An empty table has no Iceberg table yet, so dbt warns and creates an empty view.
  Run dbt again once the table has rows.

---

## 7. Recover From an Incompatible Type Change

The sink rejects a column that changes to a type that Iceberg cannot widen to **(measured)**.
Debezium's engine then stops, but its process stays up.
The wrapper detects that Debezium stopped streaming, stops the container, and fails the cycle, which counts toward the [halt](#resume-a-halted-pipeline).
In `daemon` mode, `pnpm cdc:daemon` exits non-zero with an alert.
The error starts with `Debezium stopped streaming:` and includes the root cause from the Debezium log.
CI blocks these migrations, so this applies only when one gets through.

**This permanently deletes the change history of the affected table.**
Confirm the table name and the `maindeck_<source>` namespace before step 3.

1. [Stop the pipeline](#3-stop-and-start-the-pipeline).
2. Insert a reset marker while holding a `SHARE` lock, so no open write straddles it:

   ```sql
   BEGIN;
   SET LOCAL lock_timeout = '10s';
   LOCK TABLE public.<table> IN SHARE MODE;
   INSERT INTO cdc.table_event (table_name, kind) VALUES ('<table>', 'reset');
   COMMIT;
   ```

3. [Drop the Iceberg table](#drop-iceberg-tables) `public_<table>` in namespace `maindeck_<source>`.
4. [Start the pipeline](#3-stop-and-start-the-pipeline).
5. [Backfill the table](#5-backfill-a-table).
6. [Rebuild the views](#4-rebuild-the-views).

- If the failures halted the pipeline, run `pnpm cdc:resume` before step 4.
- If the sink stops again on the same table, the WAL it replays may hold rows from before the type change **(inferred)**.
  They recreate the table with the old type.
  In that case, drop the Iceberg table again and do a [full re-snapshot](#8-full-re-snapshot).

### Drop Iceberg Tables

**This permanently deletes the data files, and no snapshot can bring them back.**
[Stop the pipeline](#3-stop-and-start-the-pipeline) first, and check the namespace before you press Enter.
Always purge: a drop without purge removes the table from the catalog but leaves every file in storage.
Leave the empty namespace in place, because MotherDuck needs it to exist.
The commands use the names without `CDC_INSTANCE`; if it is set, add `_<instance>` to the namespace.

#### Local Catalog

These commands need `uv`, which downloads the PyIceberg client on first use ([PyIceberg CLI](https://py.iceberg.apache.org/cli/)).

```bash
export PYICEBERG_CATALOG__DEFAULT__URI=http://localhost:8181
uvx --python 3.12 --from pyiceberg==0.12.0 pyiceberg list maindeck_docker
```

One table:

```bash
uvx --python 3.12 --from pyiceberg==0.12.0 pyiceberg drop table maindeck_docker.public_<table> --purge
```

Every table in the namespace:

```bash
uvx --python 3.12 --from pyiceberg==0.12.0 pyiceberg list maindeck_docker | while read -r table; do
  uvx --python 3.12 --from pyiceberg==0.12.0 pyiceberg drop table "$table" --purge </dev/null
done
```

Then run the `list` command again and confirm that the tables are gone.

Observed on scratch tables **(measured)**:

- With `--purge`, the catalog deleted every data and metadata file from MinIO.
- Without `--purge`, all nine files of the test table stayed in MinIO.
- ClickHouse reported an unknown table after the drop, and read the new table after it was created again under the same name.

To remove the files that a drop without purge left behind, confirm that the table is no longer in the catalog, then delete its folder.
The credentials are the local MinIO defaults from `apps/cdc/docker-compose.yml`:

```bash
export AWS_ACCESS_KEY_ID=maindeck AWS_SECRET_ACCESS_KEY=maindeck-local AWS_REGION=us-east-1
aws --endpoint-url http://localhost:9000 s3 rm --recursive --dryrun s3://warehouse/maindeck_docker/public_<table>/
```

Check the listed files, then run it again without `--dryrun`.
Unset the three variables afterwards.

#### Basin

Cloudflare documents `DROP TABLE ... PURGE` through Spark, which needs Java 8, 11, or 17 and the read-write token ([deleting data](https://developers.cloudflare.com/basin-catalog/deleting-data/), [Spark configuration](https://developers.cloudflare.com/basin-catalog/config-examples/spark-python/)).
**Not run against Basin.**
The same script dropped and purged scratch tables on the local catalog, with only the connection settings changed **(measured, on Java 16)**.

1. Open a new terminal at the repository root and load the settings.
   Close it afterwards, because it holds production credentials.
   Single-quote any value in the env file that contains shell characters such as `$` or `&`.

   ```bash
   set -a; source apps/cdc/.env.neon; set +a
   ```

2. Choose the tables: names separated by spaces, or `all`.

   ```bash
   export NAMESPACE=maindeck_neon
   export TABLES="public_<table>"
   ```

3. Drop them:

   ```bash
   uv run --no-project --python 3.12 --with pyspark==3.5.3 --with setuptools python - <<'PY'
   import os
   from pyspark.sql import SparkSession

   settings = {
       "type": "rest",
       "uri": os.environ["CDC_CATALOG_URI"],
       "warehouse": os.environ["CDC_CATALOG_WAREHOUSE"],
       "token": os.environ["CDC_CATALOG_TOKEN"],
       "header.X-Iceberg-Access-Delegation": "vended-credentials",
       "s3.remote-signing-enabled": "false",
   }
   builder = (
       SparkSession.builder.config(
           "spark.jars.packages",
           "org.apache.iceberg:iceberg-spark-runtime-3.5_2.12:1.6.1,org.apache.iceberg:iceberg-aws-bundle:1.6.1",
       )
       .config("spark.sql.extensions", "org.apache.iceberg.spark.extensions.IcebergSparkSessionExtensions")
       .config("spark.sql.catalog.basin", "org.apache.iceberg.spark.SparkCatalog")
   )
   for key, value in settings.items():
       builder = builder.config(f"spark.sql.catalog.basin.{key}", value)
   spark = builder.getOrCreate()

   namespace = f"basin.{os.environ['NAMESPACE']}"
   def tables():
       return [row.tableName for row in spark.sql(f"SHOW TABLES IN {namespace}").collect()]

   print("Before:", tables())
   chosen = os.environ["TABLES"].split()
   for table in tables() if chosen == ["all"] else chosen:
       spark.sql(f"DROP TABLE {namespace}.{table} PURGE")
       print("Dropped:", table)
   print("After:", tables())
   PY
   ```

4. Confirm that the `After:` line no longer lists the tables.
5. In the R2 dashboard, confirm that the tables' files are gone from the bucket.

- To only list the tables, set `TABLES=""`.
- A drop without `PURGE` leaves the files in R2, and Basin does not clean up files that no snapshot references.
- Do not delete files by hand under a table that is still in the catalog, because that can corrupt it.

---

## 8. Full Re-snapshot

Use this when the slot is lost, the WAL cap was exceeded, or an initial snapshot was interrupted and restarted.
An interrupted initial snapshot can leave rows for keys that were deleted before the restart **(inferred)**.
Losing only the offset file after the first completed drain does not need this, because Debezium resumes from the slot **(measured)**.
The wrapper refuses to run when its slot is missing or lost, and names this procedure in the error.

- Dropping the slot discards any changes it still holds, and the new snapshot replaces them with current state.
- Row changes between the last committed offset and the new snapshot never reach the change log.
- Tables look partly empty in the warehouses until the snapshot finishes.

1. [Stop the pipeline](#3-stop-and-start-the-pipeline), before you insert any marker.
2. On Neon, if a branch was restored, follow [Recover After a Branch Restore](#recover-after-a-branch-restore) instead of this procedure.
3. In `psql`, lock every captured table and insert a reset marker for each:

   ```sql
   BEGIN;
   SET LOCAL lock_timeout = '10s';
   SELECT format('LOCK TABLE %s IN SHARE MODE',
     string_agg(format('%I.%I', schemaname, tablename), ', ' ORDER BY tablename))
   FROM pg_publication_tables
   WHERE pubname = 'maindeck_cdc_<source>' AND schemaname = 'public'
   HAVING count(*) > 0
   \gexec
   INSERT INTO cdc.table_event (table_name, kind)
   SELECT tablename, 'reset'
   FROM pg_publication_tables
   WHERE pubname = 'maindeck_cdc_<source>' AND schemaname = 'public'
   RETURNING table_name, effective_lsn;
   COMMIT;
   ```

   - Application writes wait until `COMMIT`, so run the block in one go.
   - If the lock times out, run `ROLLBACK;` and try again.
4. Confirm that the insert returned every captured table.
   If it returned none, run `pnpm cdc:setup` and repeat step 3.
5. Delete the offset file:

   ```bash
   docker compose -f apps/cdc/docker-compose.yml --profile debezium run --rm --no-deps \
     --entrypoint rm debezium -f /debezium/data/offsets-<source>.dat
   ```

6. Drop the old slot, if it still exists.
   Do this before you restart, so Debezium does not replay older changes after the new snapshot:

   ```sql
   SELECT pg_drop_replication_slot(slot_name)
   FROM pg_replication_slots
   WHERE slot_name = 'maindeck_cdc_<source>';
   ```

7. Move the wrapper state aside.
   Without this the wrapper refuses to start, because it has seen the old slot, and it would tell Debezium to skip the snapshot.
   It also raises the cap for the first drain from 15 minutes to 2 hours, and clears a halt.
   Use the directory in `CDC_STATE_DIR` if it is set.

   ```bash
   mv ~/.local/state/maindeck-cdc/state-<source>.json ~/.local/state/maindeck-cdc/state-<source>.json.bak
   ```

8. [Start the pipeline](#3-stop-and-start-the-pipeline).
   End long-running transactions first: Debezium fails if creating the new slot takes longer than 40 seconds **(measured)**.
   Debezium creates the slot and takes an initial snapshot.
   If this run fails or hits its cap before the snapshot completes, start this procedure again from step 1.
9. [Rebuild the views](#4-rebuild-the-views).
10. Compare row counts between the source and the views for every table.

---

## 9. Lost Slot on Neon

Neon can lose the slot in two ways:

| Cause | Prevention |
|---|---|
| No `flush_lsn` progress for about 40 hours | The forced daily drain, as long as the local machine is on and the pipeline is not [halted](#resume-a-halted-pipeline) |
| A branch restore, which deletes every slot on the branch | None |

Check the slot:

```sql
SELECT slot_name, active, wal_status, confirmed_flush_lsn
FROM pg_replication_slots
WHERE slot_name = 'maindeck_cdc_neon';
```

- This query wakes the compute.
- If a branch was restored, follow [Recover After a Branch Restore](#recover-after-a-branch-restore).
- Otherwise, if there is no row, or `wal_status` is `lost`, do a [full re-snapshot](#8-full-re-snapshot).

### Recover After a Branch Restore

**Inferred, not rehearsed.**
**This permanently deletes the change history of every table.**

What Neon documents:

- A restore overwrites the branch with its state at an earlier timestamp or LSN, and is not a merge ([branch restore](https://neon.com/docs/postgres/backup-restore/branch-restore)).
- It deletes every replication slot on the branch and does not create them again ([logical replication](https://neon.com/docs/guides/logical-replication-neon)).

Why a normal re-snapshot is not enough **(inferred)**:

- WAL positions continue from the restore point, so new changes reuse positions that the change logs already hold for the abandoned changes.
- The views keep the row with the highest position, so abandoned rows can win over new ones.
- A new reset marker gets a lower position than those rows, so it does not hide them.
- An abandoned marker in `cdc_table_event` can have a higher position than the new rows, and would hide them.

Starting again with empty change logs avoids all four problems:

1. [Stop the pipeline](#3-stop-and-start-the-pipeline).
2. Run `pnpm cdc:setup`, because the restore point may predate the current setup.
3. Look for markers on the source that are ahead of its current position:

   ```sql
   SELECT id, table_name, kind, effective_lsn
   FROM cdc.table_event
   WHERE effective_lsn > (pg_current_wal_insert_lsn() - '0/0'::pg_lsn)::bigint;
   ```

   Expect no rows.
   If there are any, the snapshot would copy them back, so delete those rows and run `pnpm cdc:setup` again.
4. [Drop every Iceberg table](#basin) in `maindeck_neon` with `TABLES=all`.
   This must include `cdc_table_event` and `cdc_heartbeat`.
5. Do steps 5 to 7 of the [full re-snapshot](#8-full-re-snapshot): delete the offset file, drop the slot if it exists, and move the wrapper state aside.
   Skip its reset markers, because no old rows are left to hide.
6. Run `pnpm cdc:cycle` by hand, which takes the initial snapshot.
   If it fails or hits its cap before the snapshot completes, start again from step 1.
7. Reattach MotherDuck, as [Attach Basin in MotherDuck](#attach-basin-in-motherduck) shows.
8. [Rebuild the views](#4-rebuild-the-views).
9. Compare row counts between the source and the views for every table.
10. [Turn on the schedule](#schedule-the-drain-cycle).

- Rolling back a restore is another restore, so do this procedure again.
- The history can be kept only if the source's current position is already above every `__source_lsn` in every change log, and above every `effective_lsn` in `cdc_table_event`.
  In that case the markers of a normal [full re-snapshot](#8-full-re-snapshot) hide the abandoned rows, after step 2 above **(inferred)**.
  If you have not checked every table, drop them all.

Unverified:

- Whether a slot survives a compute that stays suspended for longer than 40 hours.
- How much WAL a Neon slot can retain, and how it is billed.

---

## 10. Enable Production Neon

**Enabling logical replication cannot be undone.**
It applies to the whole Neon project, restarts every compute, and drops every connection.
Do not enable it without the owner's explicit go-ahead.

### Rehearse on a Throwaway Project

**Not run.**
Rehearse with `CDC_INSTANCE=rehearsal`, so that no rehearsal object shares a name with production.
Put the settings in their own gitignored file, for example `apps/cdc/.env.rehearsal`, and run every `pnpm cdc:*` command with `CDC_ENV_FILE=apps/cdc/.env.rehearsal` in front.
That file sets `CDC_SOURCE=neon` and the throwaway project's connection, API key, project id, and endpoint id.
It may use the local catalog with `CDC_ALLOW_NEON_LOCAL_CATALOG=true`.

Follow the change and the first run below against the throwaway project, with these names:

| Where | What the rehearsal creates | How to remove it |
|---|---|---|
| Throwaway Neon project | Slot and publication `maindeck_cdc_neon_rehearsal`, the `cdc` schema, the truncate triggers, the Debezium role, and full replica identity | [Section 11](#11-roll-back-production-neon) with the rehearsal names, which also rehearses the rollback; then delete the project |
| Iceberg catalog | Namespace `maindeck_neon_rehearsal` | [Drop its tables](#drop-iceberg-tables); on Basin, use `NAMESPACE=maindeck_neon_rehearsal` and `TABLES=all` |
| `debezium_data` volume | `offsets-neon_rehearsal.dat` | Step 5 of [section 8](#8-full-re-snapshot) |
| Wrapper state directory | `state-neon_rehearsal.json` | Step 7 of [section 8](#8-full-re-snapshot) |
| ClickHouse, and DuckDB or MotherDuck | The dbt schema the rehearsal used (`DBT_SCHEMA`, default `staging`) | Drop the schema (a database in ClickHouse) in each warehouse |
| MotherDuck, if attached | The `basin_iceberg` secret and the `raw` database | Run `DROP DATABASE raw;`, then attach production as below |

- [Stop the pipeline](#3-stop-and-start-the-pipeline) before you remove anything.
- In the queries and commands below, replace `maindeck_cdc_neon` with `maindeck_cdc_neon_rehearsal`, and `maindeck_neon` with `maindeck_neon_rehearsal`.

### Before the Change


- [x] The 20-cycle drain test (test 7) passes against Docker **(measured)**.
- [ ] Settled: Debezium and ClickHouse can use Basin, and a change has reached both warehouses through it.
- [ ] A rehearsal on a throwaway Neon project is complete, and tests 8 and 9 pass there.
      It follows [Rehearse on a Throwaway Project](#rehearse-on-a-throwaway-project).
- [ ] Settled: the activity check does not wake the compute, the time it reports is current enough, and Debezium's own connection does not trigger the next cycle.
      The slot peek narrows the gap in the gate but does not settle this.
- [ ] The query that peeks at the slot has run on the throwaway project with the Debezium role.
- [ ] Settled: the forced daily drain is known to be needed or not.
- [ ] Settled: the privileges the Debezium role needs on Neon are known, and `pnpm cdc:setup` grants them.
- [ ] Settled: the production Postgres version is known, and the setup script has run on that version.
- [ ] The Neon API key is project-scoped, and its Editor access is accepted.
- [ ] The [rollback](#11-roll-back-production-neon) has been rehearsed on the throwaway project.
- [ ] The production settings are in the gitignored file `apps/cdc/.env.neon`, in the permanent checkout that will run the schedule.
      Every `pnpm cdc:*` command below runs there with `CDC_ENV_FILE=apps/cdc/.env.neon` in front.
- [ ] That file sets `CDC_SOURCE=neon`, the `CDC_SOURCE_*` connection variables, `CDC_ADMIN_USER`, `CDC_ADMIN_PASSWORD`, `CDC_NEON_API_KEY`, `CDC_NEON_PROJECT_ID`, and `CDC_NEON_ENDPOINT_ID`.
- [ ] That file has the direct host and not the pooled one, and does not set `CDC_WRAPPER_HOST` or `CDC_WRAPPER_PORT`, which the wrapper rejects.
- [ ] That file selects Basin: `CDC_CATALOG=basin`, `CDC_CATALOG_URI`, `CDC_CATALOG_WAREHOUSE`, `CDC_CATALOG_TOKEN`, and `CDC_CATALOG_READ_TOKEN`.
- [ ] That file does not set `CDC_INSTANCE` or `CDC_ALLOW_NEON_LOCAL_CATALOG`.
- [ ] That file sets `MOTHERDUCK_TOKEN` and `MOTHERDUCK_DATABASE`.
- [ ] That file sets `CDC_CLOUDFLARE_ANALYTICS_TOKEN`, so that `pnpm cdc:status` can check R2 usage.
- [ ] The catalog is enabled on the production bucket, with compaction and snapshot expiry on.
      These commands are not run; `<token>` is a token with read-write access to both R2 storage and the catalog ([manage catalogs](https://developers.cloudflare.com/basin-catalog/manage-catalogs/)):

      ```bash
      npx wrangler basin catalog enable <bucket>
      npx wrangler basin catalog compaction enable <bucket> --target-size 128 --token <token>
      npx wrangler basin catalog snapshot-expiration enable <bucket> --token <token> --older-than-days 7 --retain-last 10
      ```

- [ ] ClickHouse points at the production bucket, as [`apps/cdc/README.md`](../../apps/cdc/README.md#switch-the-catalog-to-cloudflare-basin) describes, with `--env-file apps/cdc/.env.neon`.
      The first run below checks that it can read.
- [ ] The schedule is off: `launchctl print gui/$(id -u)/com.maindeck.cdc` reports that it could not find the service.
- [ ] The rehearsal objects are removed, as [Rehearse on a Throwaway Project](#rehearse-on-a-throwaway-project) lists.
- [ ] No production object exists yet: there is no `state-neon.json` in the wrapper state directory, and Basin has no `maindeck_neon` tables.
      To check Basin, run the [Basin script](#basin) with `TABLES=""`; an empty list or a missing namespace is correct.
- [ ] A quiet window is chosen, with no ingest run or migration deploy inside it.
- [ ] The owner has given an explicit go-ahead for this irreversible change.

### Make the Change

Confirm each item by hand:

- [ ] Enable logical replication in the Neon Console, under **Settings**, **Postgres**, **Logical replication**, **Enable** ([Neon guide](https://neon.com/docs/guides/logical-replication-neon)).
      This is the irreversible step.
- [ ] Confirm that `SHOW wal_level;` returns `logical` on the production branch, over the direct connection.
- [ ] Confirm that the application has reconnected and serves requests.
- [ ] Run `CDC_ENV_FILE=apps/cdc/.env.neon pnpm cdc:setup`, which also creates the Debezium role.
- [ ] Confirm that the output lists every captured table and none from `CDC_EXCLUDED_TABLES`.

### First Run

- [ ] Run `CDC_ENV_FILE=apps/cdc/.env.neon pnpm cdc:cycle` by hand; it carries the initial snapshot and has a 2-hour cap.
      Do it right after the setup, and keep the machine awake until it ends.
      If it fails or hits the cap before the snapshot completes, do a [full re-snapshot](#8-full-re-snapshot).
      The wrapper refuses to start again until you do.
- [ ] Confirm that it exited 0, and that `CDC_ENV_FILE=apps/cdc/.env.neon pnpm cdc:status` shows a time for `lastCompletedDrain`.
- [ ] Confirm that the slot exists and `wal_status` is `reserved` or `extended`, with the query in [section 9](#9-lost-slot-on-neon).
- [ ] Confirm that ClickHouse reads `cdc_table_event` and returns at least 1, because dbt fails without that table:

      ```bash
      docker compose -f apps/cdc/docker-compose.yml exec clickhouse clickhouse-client --user maindeck --password maindeck \
        --query 'SELECT count() FROM raw.`maindeck_neon.cdc_table_event`'
      ```

- [ ] [Attach Basin in MotherDuck](#attach-basin-in-motherduck), which works only now, because the namespace must exist first.
- [ ] [Rebuild the views](#4-rebuild-the-views) on both targets, in a terminal that has loaded `apps/cdc/.env.neon`.
- [ ] Compare row counts between the source and the views for every table, in both warehouses.
- [ ] Run `CDC_ENV_FILE=apps/cdc/.env.neon pnpm cdc:status`, and confirm that it exits 0 and prints `OK:` for the fence in both warehouses and for R2.
      Explain every `Not run:` and `Pending:` line.
- [ ] [Turn on the schedule](#schedule-the-drain-cycle) and the [daily status check](#schedule-the-status-check), and confirm in the log that the next scheduled cycle ran.
- [ ] Confirm that tests 8 and 9 pass against production.
- [ ] Record Neon compute and storage for one week.

Stop and [roll back](#11-roll-back-production-neon) if the application does not recover, or if retained WAL keeps growing after completed cycles.

### Attach Basin in MotherDuck

**Not run.**
MotherDuck cannot use the `ATTACH` statement that local DuckDB uses in `dbt/profiles.yml`.
It attaches the catalog once, on its own servers, with `CREATE DATABASE` ([MotherDuck Iceberg](https://motherduck.com/docs/integrations/file-formats/apache-iceberg/), [DuckDB Iceberg catalogs](https://duckdb.org/docs/2.0/core_extensions/iceberg/catalogs.html)).
The attachment stays in the account, so this is a one-time step.

- The namespace `maindeck_neon` must already exist, so run the first cycle before this.
  In a rehearsal, load `apps/cdc/.env.rehearsal` instead and use `maindeck_neon_rehearsal` in every step.
- The database must be named `raw`, because the dbt models read that name unless `CDC_DUCKDB_LAKE_DATABASE` changes it.
- The token needs read access to both the catalog and R2 storage; an R2 object-only token fails with 401 or 403.
- MotherDuck's own example uses a read-write token.
  Using the read-only token together with `read_only true` is untested.

1. Open a new terminal at the repository root and load the settings.
   Close it afterwards, because it holds production credentials.

   ```bash
   set -a; source apps/cdc/.env.neon; set +a
   ```

2. Create the secret, the Iceberg database, and the normal database that holds the views:

   ```bash
   uv run --project dbt python - <<'PY'
   import os
   import duckdb

   env = os.environ
   connection = duckdb.connect("md:", config={"motherduck_token": env["MOTHERDUCK_TOKEN"]})
   connection.execute(f"""
       CREATE SECRET basin_iceberg IN MOTHERDUCK (
           TYPE ICEBERG,
           TOKEN '{env["CDC_CATALOG_READ_TOKEN"]}'
       )
   """)
   connection.execute(f"""
       CREATE DATABASE raw (
           TYPE ICEBERG,
           "secret" basin_iceberg,
           endpoint '{env["CDC_CATALOG_URI"]}',
           warehouse '{env["CDC_CATALOG_WAREHOUSE"]}',
           default_schema 'maindeck_neon',
           read_only true
       )
   """)
   connection.execute(f'CREATE DATABASE IF NOT EXISTS "{env["MOTHERDUCK_DATABASE"]}"')
   PY
   ```

3. In the MotherDuck UI, confirm that this returns at least 1:

   ```sql
   SELECT count(*) FROM raw.maindeck_neon.cdc_table_event;
   ```

- dbt then finds both databases, because an `md:<database>` connection attaches the whole workspace by default ([attach modes](https://motherduck.com/docs/key-tasks/authenticating-and-connecting-to-motherduck/attach-modes)).
- After a table is created, or dropped and created again, open a new connection or run:

  ```sql
  DETACH raw;
  ATTACH 'md:raw';
  ```

- To change the endpoint, the warehouse, or `read_only`, run `DROP DATABASE raw;` and repeat step 2 without the `CREATE SECRET` statement.
  This removes only the attachment, not the data in Basin.
- Never run `DROP TABLE` in this database, because it runs against the catalog.

---

## 11. Roll Back Production Neon

This rollback is partial.
`wal_level=logical` stays for the life of the project.
The data already in Iceberg is not removed; to delete it, [drop the tables](#drop-iceberg-tables).
For a rehearsal, use `maindeck_cdc_neon_rehearsal` in place of `maindeck_cdc_neon`.

1. [Stop the pipeline](#3-stop-and-start-the-pipeline) and leave the schedule off.
2. Drop the slot first, because it retains WAL:

   ```sql
   SELECT pg_drop_replication_slot(slot_name)
   FROM pg_replication_slots
   WHERE slot_name = 'maindeck_cdc_neon';
   ```

3. In `psql`, remove the remaining objects.
   Dropping the function with `CASCADE` removes the truncate trigger from every table.

   ```sql
   SET lock_timeout = '5s';
   BEGIN;
   DROP PUBLICATION IF EXISTS maindeck_cdc_neon;
   DROP FUNCTION IF EXISTS cdc.record_truncate() CASCADE;
   DROP SCHEMA IF EXISTS cdc CASCADE;
   SELECT format('ALTER TABLE %I.%I REPLICA IDENTITY DEFAULT', n.nspname, c.relname)
   FROM pg_class c
   JOIN pg_namespace n ON n.oid = c.relnamespace
   WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p') AND c.relreplident = 'f'
   \gexec
   COMMIT;
   ```

4. Drop the role named in `CDC_SOURCE_USER`:

   ```sql
   DROP OWNED BY <role>;
   DROP ROLE <role>;
   ```

5. Confirm that nothing is left:

   ```sql
   SELECT slot_name FROM pg_replication_slots WHERE slot_name = 'maindeck_cdc_neon';
   SELECT pubname FROM pg_publication WHERE pubname = 'maindeck_cdc_neon';
   SELECT tgrelid::regclass FROM pg_trigger WHERE tgname = 'cdc_record_truncate';
   SELECT relname FROM pg_class WHERE relreplident = 'f' AND relnamespace = 'public'::regnamespace;
   ```

- `DROP OWNED BY` also drops any object the role owns, so confirm first that it owns no application tables.
- Whether the Neon admin role may run `DROP OWNED BY` for another role is unverified and belongs in the rehearsal.
