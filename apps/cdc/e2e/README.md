# CDC End-to-End Tests

These tests run the whole pipeline on the local Docker stack: Postgres, Debezium, Iceberg, ClickHouse, and DuckDB.
They drive the wrapper commands and compare the current-state views with Postgres.

## Before You Start

- Set up the stack as described in [`apps/cdc/README.md`](../README.md), so that `pnpm cdc:cycle` works.
- The tests change data, and start, stop, and kill Debezium, so nothing else may use the stack while they run.
- They refuse to run unless the source is `docker` on `localhost` and the catalog is `local`.
- `psql`, `uv`, and `docker` must be on the `PATH`.

## Commands

```bash
pnpm cdc:test list                # every test and what it proves
pnpm cdc:test all                 # everything
pnpm cdc:test truncate crash      # one or more tests by name
pnpm cdc:compare                  # only compare Postgres with both warehouses
```

- The exit code is 1 if any test fails or any table differs.
- `SKIPPED` names what a test needs that the local stack does not have.
- `KNOWN FAILURE` marks a product bug that is not fixed yet, and does not fail the run.
- A known failure that passes, or that fails with another error, fails the run.

## The Comparison

`harness/compare.ts` reads the tables and columns from the publication, so a new captured table is included by itself.
It compares row counts and one SHA-256 checksum over all sorted rows.
On a difference, it prints the table and a few of the keys that differ.
Run `pnpm cdc:cycle` first, because a change that has not drained is a difference.

- Timestamps are compared in microseconds since 1970.
- Numerics are compared without trailing zeros.
- Floats are compared as the shortest decimal that names the same double.
- Arrays are compared as JSON.
- JSON, dates, booleans, and enums are compared as text.
- A null array and an empty array are treated as equal in ClickHouse only, because it cannot store a null array.
  The output counts them in a note.
- DuckDB must match exactly.

## Test Data

- Test rows use card, printing, and similar ids from 900000 to 999999, or text ids that start with `cdc-test-`.
- Test tables are named `cdc_test_*`.
- Each test starts by removing what an interrupted run left behind.

## Add a Test

Add a file to this directory that exports a `TestCase` as its default, and it is picked up by its file name.
Name it for the behavior it proves.
`harness/` holds the runner and the helpers: `harness/harness.ts` is what a test calls.
