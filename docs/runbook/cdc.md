# CDC Operations Runbook

Reference for the operator.
Each section is terse by design.
The design and its open questions (**OQ**) are in [`docs/CDC_ICEBERG_SPEC.md`](../CDC_ICEBERG_SPEC.md).

**Rehearsed on the local Docker stack only (measured):** setup, `pnpm cdc:cycle`, `pnpm cdc:status`, `pnpm cdc:resume`, and the view rebuild.
An incremental snapshot signal also worked there, but the rest of section 5 has not been rehearsed.
**Not yet rehearsed:** every other procedure, and anything on Neon, Basin, or MotherDuck.
Rehearse each one against the Docker source before you use it on Neon.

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
Run shell commands from the repository root.
Run SQL on the source database as the admin role, over the direct connection.

The wrapper reads `cdc/.env`.
To use another file, set `CDC_ENV_FILE` for each command, for example:

```bash
CDC_ENV_FILE=cdc/.env.neon pnpm cdc:status
```

- Variables already set in the shell override the file.
- Every `cdc/.env.*` file except `cdc/.env.example` is gitignored.
- Direct `docker compose` commands ignore `CDC_ENV_FILE`; pass `--env-file <file>` before `-f` instead.
- Docker Compose fills any variable that the chosen file leaves out from `cdc/.env`, so set every catalog variable in the chosen file.

| Item | Name |
|---|---|
| Replication slot | `maindeck_cdc_<source>` |
| Publication | `maindeck_cdc_<source>` |
| Iceberg namespace | `maindeck_<source>` |
| Iceberg table | `public_<table>` |
| Offset file | `/debezium/data/offsets-<source>.dat` on the `debezium_data` volume |
| Wrapper state | `~/.local/state/maindeck-cdc/state-<source>.json`, unless `CDC_STATE_DIR` is set |
| Wrapper locks | `debezium.lock.<uuid>` in the same directory, one per running process |

| Command | Use |
|---|---|
| `pnpm cdc:setup` | Apply `cdc/sql/source-setup.sql`; safe to repeat; needs `CDC_ADMIN_USER` and `CDC_ADMIN_PASSWORD` |
| `pnpm cdc:cycle` | Run one drain cycle; needs `CDC_MODE=drain`, which is the default only for `neon` |
| `pnpm cdc:daemon` | Stream until stopped; needs `CDC_MODE=daemon`, which is the default only for `docker` |
| `pnpm cdc:resume` | Clear the failure count after a halt |
| `pnpm cdc:status` | Print local state and alerts without waking the source |

- A **reset marker** is a row in `cdc.table_event` that makes the views ignore every earlier change to that table.
  The truncate trigger inserts its own; insert any other one under a `SHARE` lock, as sections 5, 7, and 8 show.
- Keep the clock on the Debezium host in sync, because the views use arrival time to order backfill rows against streamed rows.
- `CDC_EXCLUDED_TABLES` in `cdc/config.env` is the only list of tables that are not captured.

---

## 2. Read the Migration Check

The `cdc-migrations` CI job checks each migration that a pull request adds or edits.
It prints an action for every finding that is not a pass.

| Result | CI | What to do |
|---|---|---|
| Block | Fails | Change the migration as the printed action says: usually add a new column, backfill it, then drop the old one |
| Flag | Passes | Follow the printed action after the migration deploys |
| Unclassified | Fails | Decide how the pipeline handles the statement, then extend `lib/cdc/migration-check.ts` |

To run it locally:

```bash
node cdc/check-migrations.ts origin/main
```

- Captured tables are everything in `public` except `CDC_EXCLUDED_TABLES` in `cdc/config.env`.
- Adding or dropping a primary key constraint is flagged: update `primary_key` in the table's dbt model, then [rebuild the views](#4-rebuild-the-views).
- **Known gap:** dropping or renaming a primary key column is flagged, but the printed action does not mention `primary_key`.
  Update it in the dbt model anyway.
- Do not deploy a migration while a backfill is running, because Debezium does not support schema changes during an incremental snapshot.

---

## 3. Stop and Start the Pipeline

To stop it:

1. In `drain` mode, disable the cron entry that starts the cycle.
2. In `daemon` mode, press Ctrl-C in the terminal that runs `pnpm cdc:daemon`.
3. Wait for any running cycle to finish.
4. Confirm that Debezium is not listed as running:

```bash
docker compose -f cdc/docker-compose.yml --profile debezium ps
```

To start it:

- In `drain` mode, run `pnpm cdc:cycle` (with `CDC_MODE=drain` on Docker), then enable the cron entry again.
- In `daemon` mode, run `pnpm cdc:daemon`.

Notes:

- **Not yet written:** the cron entry.
  The repository does not define it, so its location depends on the machine that runs it.
- Do not start Debezium with `docker compose` directly.
  The next `cdc:cycle`, `cdc:daemon`, or `cdc:resume` stops it, prints an alert, continues, and exits 1.
- Only one wrapper process runs at a time on a machine, across both sources.
  Two simultaneous starts may both back off; run the command again.
- Do not leave the Neon pipeline stopped for long, because Neon removes a slot after about 40 hours without progress.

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
- Failures before Debezium starts also count, so a laptop that is offline for three cron runs can halt the pipeline.
- On Neon, a halt also stops the forced daily drain, so resume before the 40-hour slot limit.
- `pnpm cdc:resume` exits 1 and changes nothing if another wrapper process is running.
- Only unit tests cover the halt itself; it has not been run end to end.

---

## 4. Rebuild the Views

Run this after every migration that changes a captured table, once the change has reached Iceberg.
The views fix their column list when they are created.
Run it too once `__source_snapshot` first appears in a change log, because until then that table's view ignores backfill rows.

```bash
cd cdc/dbt
uv run dbt run --target duckdb
uv run dbt run --target clickhouse
uv run dbt test --target duckdb
uv run dbt test --target clickhouse
```

- Load the variables that `cdc/dbt/profiles.yml` reads first, including `CDC_SOURCE`.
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

Unverified:

- **OQ3:** the snapshot may not see a new column if no write has followed the DDL.
  If the new column is missing from the `r` rows, the fallback is a blocking snapshot:
  1. Restart Debezium first: [stop the pipeline](#3-stop-and-start-the-pipeline), then run `CDC_MODE=daemon pnpm cdc:daemon` **(inferred from the Debezium source)**.
  2. Send the same signal with `"type": "blocking"`.
  3. In step 5, look for `__op = 'r'` instead of `__source_snapshot = 'incremental'`, because the views treat blocking rows as initial snapshot rows.
- A transaction that is open during a real backfill has not been tested; only the offline dbt fixture covers it.
  Prefer a quiet period and compare the view with the source afterwards.
- Whether an interrupted snapshot resumes in the next cycle has not been tested here.

---

## 6. Add a New Table

A new table in `public` is captured by default, but no events arrive until the setup script adds it to the publication.

1. Decide whether the table may leave Postgres.
   If it holds credentials, sessions, or other data that must stay, add it to `CDC_EXCLUDED_TABLES` in `cdc/config.env`, deploy the migration, run `pnpm cdc:setup`, and stop here.
2. Add a dbt model with the table's primary key in `cdc/dbt/models/`, following an existing model.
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

The sink throws and stops when a column changes to a type that Iceberg cannot widen to.
CI blocks these migrations, so this applies only when one gets through.

**This permanently deletes the change history of the affected table.**
Confirm the table name and the `<source>` namespace before step 3.

1. [Stop the pipeline](#3-stop-and-start-the-pipeline).
2. Insert a reset marker while holding a `SHARE` lock, so no open write straddles it:

   ```sql
   BEGIN;
   SET LOCAL lock_timeout = '10s';
   LOCK TABLE public.<table> IN SHARE MODE;
   INSERT INTO cdc.table_event (table_name, kind) VALUES ('<table>', 'reset');
   COMMIT;
   ```

3. Drop the Iceberg table `public_<table>` in namespace `maindeck_<source>`.
   **Not yet written:** the client and command for this step.
   The warehouses attach the catalog for reading, so it needs a client with the read-write catalog token.
4. [Start the pipeline](#3-stop-and-start-the-pipeline).
5. [Backfill the table](#5-backfill-a-table).
6. [Rebuild the views](#4-rebuild-the-views).

- If the failures halted the pipeline, run `pnpm cdc:resume` before step 4.
- If the sink stops again on the same table, the WAL it replays may hold rows from before the type change **(inferred)**.
  They recreate the table with the old type.
  In that case, drop the Iceberg table again and do a [full re-snapshot](#8-full-re-snapshot).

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
2. On Neon, if a branch was restored, do the checks in [section 9](#9-lost-slot-on-neon) first.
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
   docker compose -f cdc/docker-compose.yml --profile debezium run --rm --no-deps \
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
- If there is no row, or `wal_status` is `lost`, do a [full re-snapshot](#8-full-re-snapshot).

After a branch restore, do these first:

1. Run `pnpm cdc:setup`, because the restore point may predate the current setup.
2. Compare the current WAL position with the highest `__source_lsn` in the change logs:

   ```sql
   SELECT (pg_current_wal_insert_lsn() - '0/0'::pg_lsn)::bigint;
   ```

3. If the change logs hold a higher value, stop and do not continue with the re-snapshot.
   Reset markers would sort before the abandoned rows, so the views could keep showing them **(inferred)**.
   **Not yet written:** the recovery for this case.
   The likely fix is to drop the affected Iceberg tables, which deletes their history.

Unverified:

- **OQ8:** whether a slot survives a compute that stays suspended for longer than 40 hours.
- **OQ10:** how much WAL a Neon slot can retain, and how it is billed.

---

## 10. Enable Production Neon

**Enabling logical replication cannot be undone.**
It applies to the whole Neon project, restarts every compute, and drops every connection.
Do not enable it without the owner's explicit go-ahead.

Before the change:

- [x] The 20-cycle drain test (test 7) passes against Docker **(measured)**.
- [ ] **OQ1** is settled: Debezium and ClickHouse can use Basin, and a change has reached both warehouses through it.
- [ ] A rehearsal on a throwaway Neon project is complete, and tests 8 and 9 pass there.
      A rehearsal may use the local catalog with `CDC_ALLOW_NEON_LOCAL_CATALOG=true`.
- [ ] **OQ7** is settled: the activity check does not wake the compute, and Debezium's own connection does not trigger the next cycle.
- [ ] **OQ8** is settled: the forced daily drain is known to be needed or not.
- [ ] **OQ11** is settled: the privileges the Debezium role needs on Neon are known, and `pnpm cdc:setup` grants them.
- [ ] **OQ6** is settled: the production Postgres version is known, and the setup script has run on that version.
- [ ] The Neon API key is project-scoped, and its Editor access is accepted (**OQ9**).
- [ ] The [rollback](#11-roll-back-production-neon) has been rehearsed on the throwaway project.
- [ ] The production settings are in a gitignored file such as `cdc/.env.neon`, and every command and the cron entry select it with `CDC_ENV_FILE`.
- [ ] That file has the direct host and not the pooled one, and does not set `CDC_WRAPPER_HOST` or `CDC_WRAPPER_PORT`, which the wrapper rejects.
- [ ] That file selects Basin: `CDC_CATALOG=basin`, `CDC_CATALOG_URI`, `CDC_CATALOG_WAREHOUSE`, `CDC_CATALOG_TOKEN`, and `CDC_CATALOG_READ_TOKEN`.
- [ ] That file does not set `CDC_ALLOW_NEON_LOCAL_CATALOG`.
- [ ] ClickHouse reads Basin, as [`cdc/README.md`](../../cdc/README.md#switch-the-catalog-to-cloudflare-basin) describes.
- [ ] MotherDuck reads Basin.
      **Not yet written:** the exact statements; section 3 of the spec describes the setup.
- [ ] Nothing remains from the rehearsal, because it uses the same names as production: `state-neon.json` is moved aside, `offsets-neon.dat` is deleted, and Basin has no `maindeck_neon` tables.
      Section 8 has the commands for the first two.
      **Not yet written:** the command to drop Iceberg tables.
- [ ] A quiet window is chosen, with no ingest run or migration deploy inside it.
- [ ] The owner has given an explicit go-ahead for this irreversible change.

The change, with each item confirmed by hand:

- [ ] Enable logical replication in the Neon project settings.
- [ ] Confirm that `SHOW wal_level;` returns `logical`.
- [ ] Confirm that the application has reconnected and serves requests.
- [ ] Run `pnpm cdc:setup` with `CDC_SOURCE=neon`, which also creates the Debezium role.
- [ ] Confirm that the output lists every captured table and none from `CDC_EXCLUDED_TABLES`.

First run:

- [ ] Run `pnpm cdc:cycle` by hand; it carries the initial snapshot and has a 2-hour cap.
      If it fails or hits the cap before the snapshot completes, do a [full re-snapshot](#8-full-re-snapshot).
- [ ] Confirm that the Iceberg table `cdc_table_event` exists, because dbt fails without it.
- [ ] [Rebuild the views](#4-rebuild-the-views) and compare row counts with the source.
- [ ] Enable the cron entry.
- [ ] Confirm that tests 8 and 9 pass against production.
- [ ] Record Neon compute and storage for one week.

Stop and [roll back](#11-roll-back-production-neon) if the application does not recover, or if retained WAL keeps growing after completed cycles.

---

## 11. Roll Back Production Neon

This rollback is partial.
`wal_level=logical` stays for the life of the project.
The data already in Iceberg is not removed.

1. [Stop the pipeline](#3-stop-and-start-the-pipeline) and leave the cron entry disabled.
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
- Whether the Neon admin role may run `DROP OWNED BY` for another role is unverified and belongs in the rehearsal (**OQ11**).
