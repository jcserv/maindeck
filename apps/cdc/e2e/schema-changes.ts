import type { Harness, TestCase } from "./harness/harness";

async function run(h: Harness): Promise<void> {
  await h.withTestTable(
    "schema",
    "id int primary key, code text not null, amount int, old_name text, dropped text",
    async (table) => {
      await h.sql(`
        insert into ${table} select n, 'code ' || n, n, 'name ' || n, 'dropped ' || n
        from generate_series(1, 3) n`);
      await h.drain();
      await h.verify();

      h.step("add a column without a default");
      await h.sql(`alter table ${table} add column plain text`);
      await h.sql(`update ${table} set plain = 'set' where id = 1`);
      await h.drain();
      await h.verify();

      h.step("add a column with a default");
      await h.sql(`alter table ${table} add column with_default text not null default 'the default'`);
      await h.sql(`update ${table} set plain = 'again' where id = 1`);
      await h.drain();
      await h.rebuildViews();
      await h.expectDifferent(table);
      await h.backfill(table);
      await h.verify();

      h.step("rename a column");
      await h.sql(`alter table ${table} rename column old_name to new_name`);
      await h.sql(`update ${table} set new_name = 'renamed' where id = 1`);
      await h.backfill(table);
      await h.verify();

      h.step("drop a column");
      await h.sql(`alter table ${table} drop column dropped`);
      await h.sql(`insert into ${table} (id, code, amount) values (4, 'code 4', 4)`);
      await h.drain();
      await h.verify();

      h.step("widen int to bigint");
      await h.sql(`alter table ${table} alter column amount type bigint`);
      await h.sql(`insert into ${table} (id, code, amount) values (5, 'code 5', 5000000000)`);
      await h.drain();
      await h.verify();

      h.step("replace the primary key");
      await h.sql(`
        alter table ${table} drop constraint ${table}_pkey;
        alter table ${table} add primary key (code);
        insert into ${table} (id, code, amount) values (5, 'code 6', 6);
        delete from ${table} where code = 'code 2'`);
      await h.drain();
      await h.verify();
    },
  );
}

export default {
  spec: "1a",
  proves: "add, rename, drop, widen and a new primary key behave as section 6 says",
  run,
} satisfies TestCase;
