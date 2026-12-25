import os
import subprocess
import sys
import tempfile
from datetime import datetime, timedelta, timezone
from decimal import Decimal
from pathlib import Path

import duckdb

PROJECT = Path(__file__).resolve().parent.parent
META = (
    "__op varchar, __table varchar, __source_lsn bigint, __source_txId bigint, "
    "__source_ts_ns bigint, __ts_ms timestamptz, __deleted varchar"
)
SNAPSHOT_META = f"{META}, __source_snapshot varchar"
EPOCH = datetime(2026, 1, 1, tzinfo=timezone.utc)


def meta(op, table, lsn, arrival=None):
    arrived = EPOCH + timedelta(milliseconds=lsn if arrival is None else arrival)
    return (op, table, lsn, 1, 0, arrived, "true" if op == "d" else "false")


def insert(con, table, values):
    con.execute(f"insert into fixture.{table} values ({','.join('?' * len(values))})", values)


def snapshot_meta(op, table, lsn, snapshot=None, arrival=None):
    return (*meta(op, table, lsn, arrival), snapshot)


CARD = [
    ("snapshot row only", 1, [("r", 900, "Forest")], "Forest"),
    ("insert then update", 2, [("c", 1100, "Bolt"), ("u", 1200, "Lightning Bolt")], "Lightning Bolt"),
    ("update across an LSN digit boundary", 3, [("r", 900, "old"), ("u", 999, "older"), ("u", 1000, "newest")], "newest"),
    ("delete", 4, [("r", 900, "gone"), ("u", 1300, "gone"), ("d", 1400, "gone")], None),
    ("exact duplicates", 5, [("c", 1500, "dup"), ("c", 1500, "dup"), ("c", 1500, "dup")], "dup"),
    ("duplicated delete", 6, [("c", 1510, "x"), ("d", 1520, "x"), ("c", 1510, "x"), ("d", 1520, "x")], None),
    ("five updates in one transaction", 7, [("u", 1600 + i, f"v{i}") for i in (3, 1, 5, 2, 4)], "v5"),
    ("primary key change, old key", 8, [("c", 1700, "moved"), ("d", 1710, "moved")], None),
    ("primary key change, new key", 9, [("c", 1710, "moved")], "moved"),
    ("snapshot and update at one LSN", 10, [("r", 1800, "snapshot"), ("u", 1800, "streamed"), ("r", 1800, "snapshot")], "streamed"),
    ("snapshot and delete at one LSN", 11, [("r", 1810, "snapshot"), ("d", 1810, "streamed")], None),
    ("delete then insert of one key", 12, [("d", 1900, "first"), ("c", 1910, "second")], "second"),
    ("LSN above 32 bits", 13, [("u", 2**33, "high"), ("u", 2**32 - 1, "low")], "high"),
    ("in-flight update beats the initial snapshot", 14, [("r", 1000, "old", "true"), ("u", 950, "new", "false", 1001)], "new"),
    ("in-flight update beats a snapshot row without the marker value", 15, [("r", 1000, "old"), ("u", 950, "new", None, 1001)], "new"),
    ("in-flight delete beats the initial snapshot", 16, [("r", 1000, "gone", "last"), ("d", 950, "gone", "false", 1001)], None),
    ("every initial snapshot value ranks as initial", 17, [("r", 1000 + i, "old", value) for i, value in enumerate(["true", "first", "first_in_data_collection", "last_in_data_collection", "last"])] + [("u", 950, "new", "false", 1010)], "new"),
    ("newest of two initial snapshots", 18, [("r", 1000, "first try", "true"), ("r", 1100, "second try", "true")], "second try"),
    ("backfill beats an older streamed row", 19, [("u", 1000, "old", "false"), ("r", None, "backfilled", "incremental", 1100)], "backfilled"),
    ("backfill beats the initial snapshot", 20, [("r", 1000, "old", "true"), ("r", None, "backfilled", "incremental", 1100)], "backfilled"),
    ("streamed row after the backfill", 21, [("r", None, "backfilled", "incremental", 1100), ("u", 1200, "new", "false")], "new"),
    ("streamed row beats a backfill at the same position", 22, [("r", 1100, "backfilled", "incremental"), ("u", 1100, "new", "false")], "new"),
    ("in-flight update beats the backfill", 23, [("r", 1100, "backfilled", "incremental"), ("u", 950, "new", "false", 1101)], "new"),
    ("in-flight delete beats the backfill", 24, [("r", None, "backfilled", "incremental", 1100), ("d", 950, "gone", "false", 1101)], None),
    ("newest of two backfills", 25, [("r", None, "second", "incremental", 1200), ("r", None, "first", "incremental", 1100)], "second"),
    ("replayed old update after the backfill", 26, [("u", 1000, "old", "false"), ("u", 1050, "newer", "false"), ("r", None, "backfilled", "incremental", 1100), ("u", 1000, "old", "false", 1150), ("u", 1050, "newer", "false", 1160)], "backfilled"),
    ("blocking snapshot without a marker beats an older streamed row", 28, [("r", 1000, "old", "true"), ("u", 1100, "older", "false"), ("r", 1200, "blocking", "true")], "blocking"),
    ("blocking snapshot stamped with the slot creation LSN", 29, [("r", 1000, "old", "true"), ("u", 1100, "older", "false"), ("r", 1000, "blocking", "true", 1200)], "blocking"),
    ("in-flight update beats a blocking snapshot", 30, [("u", 1100, "older", "false"), ("r", 1200, "blocking", "true"), ("u", 1150, "new", "false", 1201)], "new"),
    ("row known only from a backfill", 27, [("r", None, "backfilled", "incremental", 1100)], "backfilled"),
]

PRINTING = [
    ("row before the truncate", 1, [("r", 900, "1.10"), ("u", 1999, "1.20")], None),
    ("row inserted at the marker LSN", 2, [("c", 2000, "2.00")], "2.00"),
    ("key reused after the truncate", 3, [("c", 1000, "3.00"), ("c", 2100, "3.33")], "3.33"),
    ("null after a value", 4, [("c", 2200, "4.00"), ("u", 2300, None)], "null"),
    ("backfill before the marker", 5, [("r", None, "5.00", "incremental", 1900)], None),
    ("backfill after the marker", 6, [("u", 1900, "6.00"), ("r", None, "6.66", "incremental", 2100)], "6.66"),
    ("re-snapshot beats a backfill from before the marker", 7, [("r", None, "7.00", "incremental", 1900), ("r", 2100, "7.77", "true")], "7.77"),
]

EVENTS = [
    ("card", "bootstrap", 0),
    ("printing", "truncate", 1500),
    ("printing", "truncate", 2000),
    ("printing", "truncate", 1700),
    ("deck", "truncate", 2**40),
]


def build(path):
    con = duckdb.connect(str(path))
    con.execute("create schema fixture")
    con.execute(f"create table fixture.public_card (id integer, name varchar, colors varchar[], legalities varchar, {SNAPSHOT_META})")
    con.execute(f"create table fixture.public_printing (id integer, price_usd decimal(10,2), {SNAPSHOT_META})")
    con.execute(f"create table fixture.public_holding (user_id varchar, printing_id integer, is_foil boolean, quantity integer, {META})")
    con.execute(f"create table fixture.public_deck (id varchar, format varchar, {META})")
    con.execute(f"create table fixture.cdc_table_event (id bigint, table_name varchar, kind varchar, effective_lsn bigint, {META})")
    for _, key, changes, _ in CARD:
        for op, lsn, name, *position in changes:
            insert(con, "public_card", (key, name, ["R", "G"], "{}", *snapshot_meta(op, "card", lsn, *position)))
    for _, key, changes, _ in PRINTING:
        for op, lsn, price, *position in changes:
            insert(con, "public_printing", (key, price, *snapshot_meta(op, "printing", lsn, *position)))
    for user, printing, foil, quantity, op, lsn, *arrival in [
        ("u1", 1, False, 1, "c", 1000),
        ("u1", 1, True, 2, "c", 1001),
        ("u2", 1, False, 3, "c", 1002),
        ("u1", 1, True, 5, "u", 1003),
        ("u2", 1, False, 3, "d", 1004),
        ("u3", 1, False, 1, "r", 1000),
        ("u3", 1, False, 9, "u", 950, 1005),
    ]:
        insert(con, "public_holding", (user, printing, foil, quantity, *meta(op, "holding", lsn, *arrival)))
    con.execute("insert into fixture.public_deck values (?,?,?,?,?,?,?,?,?)", ("d1", "MODERN", *meta("r", "deck", 900)))
    for i, (table, kind, lsn) in enumerate(EVENTS):
        con.execute("insert into fixture.cdc_table_event values (?,?,?,?,?,?,?,?,?,?,?)", (i, table, kind, lsn, *meta("c", "table_event", lsn)))
    con.close()


def main():
    failures = []

    def check(label, actual, expected):
        ok = actual == expected
        print(f"{'ok  ' if ok else 'FAIL'} {label}: {actual!r}" + ("" if ok else f", expected {expected!r}"))
        if not ok:
            failures.append(label)

    with tempfile.TemporaryDirectory() as directory:
        path = Path(directory) / "lake.duckdb"
        env = {k: v for k, v in os.environ.items() if not k.startswith(("CDC_", "MOTHERDUCK_"))}
        env |= {
            "CDC_CATALOG": "none",
            "CDC_DBT_SCHEMA": "current_state",
            "CDC_DUCKDB_PATH": str(path),
            "CDC_DUCKDB_LAKE_DATABASE": "lake",
            "CDC_ICEBERG_NAMESPACE": "fixture",
            "DBT_TARGET_PATH": str(Path(directory) / "target"),
            "DBT_LOG_PATH": str(Path(directory) / "logs"),
        }

        def dbt(command, *args):
            result = subprocess.run(
                ["dbt", command, "--project-dir", PROJECT, "--profiles-dir", PROJECT, "--target", "duckdb", *args],
                env=env, capture_output=True, text=True,
            )
            return result.returncode, result.stdout + result.stderr

        def expect(label, command, code, *args):
            actual, output = dbt(command, *args)
            check(label, actual, code)
            if actual != code:
                print(output)
            return output

        def query(sql):
            with duckdb.connect(str(path)) as con:
                return con.execute(sql).fetchall()

        build(path)
        expect("dbt run exits 0", "run", 0)
        expect("dbt test exits 0", "test", 0)

        cards = dict(query("select id, name from current_state.card"))
        for label, key, _, expected in CARD:
            check(f"card {label}", cards.get(key), expected)
        check("card row count", query("select count(*) from current_state.card"), [(sum(c[3] is not None for c in CARD),)])
        check("array survives", query("select colors from current_state.card where id = 1"), [(["R", "G"],)])

        printings = dict(query("select id, price_usd from current_state.printing"))
        for label, key, _, expected in PRINTING:
            if expected == "null":
                check(f"printing {label}", (key in printings, printings.get(key)), (True, None))
            else:
                check(f"printing {label}", printings.get(key), Decimal(expected) if expected else None)

        check("composite key", query("select * from current_state.holding where user_id <> 'u3' order by is_foil"), [("u1", 1, False, 1), ("u1", 1, True, 5)])
        check("in-flight update without the snapshot column", query("select quantity from current_state.holding where user_id = 'u3'"), [(9,)])
        check("marker above every row empties the view", query("select count(*) from current_state.deck"), [(0,)])
        check("table without a change log is an empty view", query("select count(*) from current_state.follow"), [(0,)])

        query("alter table fixture.public_card add column rarity_note varchar")
        query("update fixture.public_card set rarity_note = 'new' where id = 1")
        output = expect("stale view columns fail the tests", "test", 1, "--select", "views_match_change_logs")
        check("stale view is named", "card: view columns are stale" in output, True)
        expect("dbt run picks up the new column", "run", 0)
        expect("tests pass after the rebuild", "test", 0)
        check("new column is readable", query("select rarity_note from current_state.card where id = 1"), [("new",)])

        query("create table fixture.public_unmodelled as select * from fixture.public_deck")
        output = expect("captured table without a model fails the tests", "test", 1, "--select", "views_match_change_logs")
        check("missing model is named", "unmodelled: captured but has no model" in output, True)
        query("drop table fixture.public_unmodelled")

        backfill = f"insert into fixture.public_holding select 'u3', 1, false, 10, * from (values ('r', 'holding', null, null, null, timestamptz '{EPOCH + timedelta(days=1)}', 'false'"
        query(f"{backfill}))")
        output = expect("null LSN on an unlabelled row fails the tests", "test", 1, "--select", "no_null_position")
        check("null LSN is the only failure", "ERROR=1" in output, True)
        query("delete from fixture.public_holding where __source_lsn is null")

        query("alter table fixture.public_holding add column __source_snapshot varchar")
        query(f"{backfill}, 'incremental'))")
        expect("dbt run picks up the snapshot column", "run", 0)
        expect("tests pass with a null LSN on a backfill row", "test", 0)
        check("backfill after the snapshot column appears", query("select quantity from current_state.holding where user_id = 'u3'"), [(10,)])

        query("update fixture.public_card set legalities = '__debezium_unavailable_value' where id = 1")
        expect("placeholder value fails the tests", "test", 1, "--select", "no_unavailable_value")

    print(f"{len(failures)} failures")
    sys.exit(bool(failures))


main()
