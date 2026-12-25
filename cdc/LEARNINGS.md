# CDC PoC Learnings

What we learned from running the Debezium to Iceberg pipeline against production Neon on 2026-12-25.
The design is in [`docs/CDC_ICEBERG_SPEC.md`](../docs/CDC_ICEBERG_SPEC.md) and the operating steps are in [`docs/runbook/cdc.md`](../docs/runbook/cdc.md).

- [Summary](#summary)
- [What Worked](#what-worked)
- [What Went Wrong](#what-went-wrong)
- [Not Proven Yet](#not-proven-yet)
- [Decisions Before Production](#decisions-before-production)
- [Recommended Order](#recommended-order)

## Summary

- The pipeline works end to end on production: Neon, Debezium, Basin Catalog on R2, ClickHouse Cloud, and MotherDuck.
- Nothing keeps it running.
  Cycles are started by hand, and Neon removes an inactive replication slot after about 40 hours, which forces a full re-snapshot.
- The original requirement, that Neon can still scale to zero, is not verified yet.

## What Worked

All of these were measured on production.

- **Drain and exit.**
  The first cycle took the initial snapshot of 14 tables, about 150,000 rows from a 140 MB database, in about 2 minutes.
  Later cycles with almost no changes took about 40 seconds.
- **Equal row counts.**
  All 14 tables had the same row count in Neon, ClickHouse Cloud, and MotherDuck after the snapshot.
- **One copy, two warehouses.**
  ClickHouse Cloud and MotherDuck both read the same Iceberg tables through Basin Catalog with a read-only token.
- **Layers.**
  The CDC project ends at the `raw` database, which holds the change logs.
  The top-level `dbt/` project owns `staging` (`stg_<table>` views that collapse a change log to the current state) and everything above it.
- **Status check.**
  `pnpm cdc:status` reads fence freshness and source columns through both warehouses, and reported both as OK.

## What Went Wrong

- **The cloud services differ from the local stack in ways the local tests cannot catch.**
  All three production failures happened only in the cloud:
  - Basin Catalog answers with brotli compression, and the Debezium image cannot load its brotli decoder (`UnsatisfiedLinkError` in `RESTSessionCatalog.fetchConfig`).
    The sink now sends `Accept-Encoding: gzip`.
  - ClickHouse Cloud rejects a bearer token in `catalog_credential`, which expects `client_id:client_secret`.
    The attach script now sends `auth_header`.
  - R2 API tokens with object-only scope get 403 from the catalog.
    The tokens must be "Admin Read & Write" for Debezium and "Admin Read only" for the warehouses.
- **The local catalog fixture is fragile.**
  The Iceberg REST fixture keeps a SQLite read lock open after a restart with an existing database.
  With its default pool of two connections, writes then fail with 500 (`SQLITE_BUSY`).
  In a probe, 2 of 6 writes succeeded with the default pool and 6 of 6 with `CATALOG_CLIENTS=1`, which the Compose file now sets.
  A green local run is weaker evidence than it looks.
- **Names chosen early are expensive to change later.**
  Renaming the lake database from `iceberg` to `raw` only needed a reattach in each warehouse.
  Renaming the Iceberg namespace `maindeck_neon` needs a full re-snapshot.
- **Setup is manual and holds state in several places.**
  Tokens, roles, and attachments were created by hand in the Neon, Cloudflare, ClickHouse Cloud, and MotherDuck consoles.
  None of it is reproducible from the repository.
- **The setup role has more privilege than it needs.**
  `CDC_ADMIN_USER` must own the captured tables, so setup runs as `neondb_owner`.
- **dbt does not render Jinja in `vars` in `dbt_project.yml`.**
  The namespace therefore cannot be derived there, and dbt now requires `CDC_ICEBERG_NAMESPACE`.
  A run without it fails instead of reading another pipeline's change logs.
- **MotherDuck does not drop the default database.**
  `DROP DATABASE` on an attachment fails until another database is selected with `USE`.

## Not Proven Yet

- **Neon scale to zero with the slot present.**
  This was the reason for the drain-and-exit design.
- **R2 usage check.**
  `pnpm cdc:status` exits 1 because Cloudflare analytics returns no storage or operations for the bucket.
  The cause is not known.
  Analytics lag on a new bucket is a guess.
- **Compaction and snapshot expiry on the bucket.**
  Every cycle adds small files and metadata, and nothing bounds them yet.
- **Schema changes, truncates, crash recovery, and backfills on production.**
  These are only tested on the local stack.
- **The full local suite on the new dbt layout.**
  The offline dbt fixture and four end-to-end tests passed (`3-transaction-order`, `3-row-changes`, `1a-incompatible-type`, `1a-live-backfill`).
  The rest of `pnpm cdc:test all` was stopped before it finished.
- **Real change volume.**
  The production database was almost idle during the test.

## Decisions Before Production

1. **Where the cycles run.**
   A laptop schedule stops when the laptop does, and the slot is removed after about 40 idle hours.
   The runner must be always available and must alert when a cycle is missed.
2. **Where the state lives.**
   Debezium offsets are in a local Docker volume and the wrapper state is in `~/.local/state/maindeck-cdc`.
   Both must move to durable storage if the runner does not keep its disk.
3. **Who runs dbt, and when.**
   The staging views must be rebuilt after every migration that changes a captured table.
   This is manual today.
4. **Secrets and privileges.**
   The credentials are in a local `cdc/.env.neon`.
   They belong in the runner's secret store, with a setup role that has only the privileges it needs.
5. **The namespace name.**
   Decide between `maindeck_neon` and another name before more depends on it.
6. **Infrastructure as code.**
   Decide which of the manual console steps to codify.

## Recommended Order

1. Verify that Neon scales to zero with the slot present, because a failure there changes the design.
2. Choose the runner.
   Decisions 2 to 4 follow from that choice.
3. Enable and verify compaction and snapshot expiry, and resolve the R2 usage alert.
4. Run the full local suite on the new layout, then rehearse a schema change and a backfill on production.
