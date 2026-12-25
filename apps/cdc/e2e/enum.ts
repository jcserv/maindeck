import type { Harness, TestCase } from "./harness/harness";

const TYPE = "cdc_test_color";

async function run(h: Harness): Promise<void> {
  await h.sql(`drop table if exists cdc_test_enum; drop type if exists ${TYPE}`);
  await h.sql(`create type ${TYPE} as enum ('red', 'blue')`);
  await h.cleanUpAfter(
    () =>
      h.withTestTable("enum", `id int primary key, color ${TYPE}`, async (table) => {
        await h.sql(`insert into ${table} values (1, 'red'), (2, 'blue')`);
        await h.drain();
        await h.verify();

        await h.sql(`alter type ${TYPE} add value 'green'`);
        await h.sql(`insert into ${table} values (3, 'green')`);
        await h.drain();
        await h.expectEqual();

        await h.sql(`alter type ${TYPE} rename value 'red' to 'crimson'`);
        await h.sql(`insert into ${table} values (4, 'crimson')`);
        await h.drain();
        await h.expectDifferent(table);
        await h.backfill(table);
        await h.verify();
      }),
    () => h.sql(`drop type ${TYPE}`),
  );
}

export default {
  spec: "1b",
  proves: "a new enum value needs no action, and a renamed one is correct after a backfill",
  run,
} satisfies TestCase;
