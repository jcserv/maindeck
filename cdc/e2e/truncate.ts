import type { Harness, TestCase } from "./harness/harness";

async function run(h: Harness): Promise<void> {
  await h.withTestTable("truncated", "id int primary key, note text", async (table) => {
    await h.sql(`insert into ${table} select n, 'old' from generate_series(1, 5) n`);
    await h.drain();
    await h.verify();

    await h.sql(`truncate ${table}`);
    await h.sql(`insert into ${table} values (1, 'new'), (6, 'new')`);
    await h.drain();
    await h.expectEqual();

    await h.sql(`
      begin;
      insert into ${table} values (7, 'before the truncate');
      truncate ${table};
      insert into ${table} values (6, 'after the truncate');
      commit;`);
    await h.drain();
    await h.expectEqual();

    await h.sql(`truncate ${table}`);
    await h.drain();
    await h.expectEqual();
  });
}

export default {
  spec: "2",
  proves: "no row from before a truncate remains, including inside one transaction",
  run,
} satisfies TestCase;
