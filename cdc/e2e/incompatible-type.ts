import type { Harness, TestCase } from "./harness/harness";

async function run(h: Harness): Promise<void> {
  await h.withTestTable("retyped", "id int primary key, value text", async (table) => {
    await h.sql(`insert into ${table} values (1, '10'), (2, '20'), (3, '30')`);
    await h.drain();
    await h.verify();

    const since = new Date().toISOString();
    await h.changeToIncompatibleType(table);
    const cycle = h.wrapper("cycle");
    try {
      await h.waitForEngineFailure(since, 120_000);
    } finally {
      cycle.interrupt();
    }
    h.check((await cycle.finished).code !== 0, "The cycle passed after an incompatible type change");

    h.step("runbook section 7");
    const blocks = await h.runbookBlocks(7, table);
    const marker = blocks.find(({ code }) => code.includes("'reset'"));
    await h.runRunbookBlock(marker, "sql", "'reset'");
    const connect = blocks.find(({ code }) => code.includes("PYICEBERG_CATALOG__DEFAULT__URI"));
    const drop = blocks.find(({ code }) => code.includes(`public_${table} --purge`));
    await h.runRunbookBlock(
      connect && { ...connect, code: `${connect.code}\n${drop?.code}` },
      "bash",
      `public_${table} --purge`,
    );
    h.check(
      (await h.icebergSnapshots(`public_${table}`)).length === 0,
      "The runbook command did not drop the Iceberg table",
    );
    await h.resume();
    await h.backfill(table);
    await h.verify();
  });
}

export default {
  spec: "1a",
  proves: "the sink rejects an incompatible type change, and runbook section 7 recovers the table",
  run,
} satisfies TestCase;
