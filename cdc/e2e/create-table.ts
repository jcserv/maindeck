import type { Harness, TestCase } from "./harness/harness";

const TABLE = "cdc_test_created";

async function run(h: Harness): Promise<void> {
  // Runbook section 6: rows written before setup are not captured, so they need the backfill.
  await h.withTestTable("created", "id int primary key, note text", async (table) => {
    await h.sql(`insert into ${table} values (3, 'after setup')`);
    await h.drain();
    await h.rebuildViews();
    await h.expectDifferent(table);
    await h.backfill(table);
    await h.verify();
  }, `insert into ${TABLE} values (1, 'before setup'), (2, 'before setup')`);
}

export default {
  spec: "2",
  proves: "a new table is captured after setup, and a backfill adds the rows written before it",
  run,
} satisfies TestCase;
