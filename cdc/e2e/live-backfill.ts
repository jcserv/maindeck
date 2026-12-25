import type { Harness, TestCase } from "./harness/harness";

async function run(h: Harness): Promise<void> {
  await h.withTestTable("live", "id int primary key, note text", async (table) => {
    await h.sql(`insert into ${table} select n, 'note ' || n from generate_series(1, 50) n`);
    await h.drain();
    await h.verify();

    const daemon = h.wrapper("daemon");
    try {
      await h.waitFor("the replication slot to become active", 120_000, async () =>
        Boolean(
          await h.count(
            `select count(*) from pg_replication_slots where slot_name = '${h.config.slotName}' and active`,
          ),
        ),
      );
      await h.sql(`update ${table} set note = 'streamed' where id = 1`);
      await h.sleep(5_000);
      await h.sql(`alter table ${table} add column added text not null default 'the default'`);
      const since = await h.sendBackfill([table]);
      h.step("waiting for the daemon to commit the backfill");
      await h.waitFor(
        "the backfill",
        15 * 60_000,
        () => h.backfillArrived(table, since),
        10_000,
      );
    } finally {
      daemon.interrupt();
      await daemon.finished;
    }
    await h.drain();
    await h.verify();
  });
}

export default {
  spec: "1a",
  proves: "a backfill sent straight after ADD COLUMN sees the new column under the daemon",
  run,
} satisfies TestCase;
