import type { Harness, TestCase } from "./harness/harness";

async function run(h: Harness): Promise<void> {
  await h.insertCards(900001, 900008);
  await h.drain();
  await h.verify();

  const blocks = await h.runbookBlocks(8);
  h.check(blocks.length === 4, `Runbook section 8 has ${blocks.length} code blocks, expected 4`);
  const [marker, offsets, slot, state] = blocks;

  await h.sql("update card set oracle_text = 'before the marker' where id = 900001");
  await h.sql("delete from card where id = 900002");
  h.step("runbook section 8, steps 3 to 7");
  await h.runRunbookBlock(marker, "sql", "'reset'");
  await h.runRunbookBlock(offsets, "bash", "offsets-");
  await h.runRunbookBlock(slot, "sql", "pg_drop_replication_slot");
  await h.sql("update card set oracle_text = 'in the gap' where id = 900003");
  await h.sql("delete from card where id = 900004");
  await h.runRunbookBlock(
    state && {
      ...state,
      code: state.code.replaceAll("~/.local/state/maindeck-cdc", h.config.stateDir),
    },
    "bash",
    ".json.bak",
  );

  const first = await h.connect();
  const second = await h.connect();
  try {
    await first.query("begin");
    await first.query("update card set oracle_text = 'open before the slot' where id = 900005");
    await first.query("delete from card where id = 900006");
    const drained = h.drain();
    drained.catch(() => {});
    await h.waitFor("the new slot", 180_000, async () =>
      Boolean(
        await h.count(
          `select count(*) from pg_replication_slots where slot_name = '${h.config.slotName}'`,
        ),
      ),
    );
    await second.query("begin");
    await second.query("update card set oracle_text = 'open during the slot' where id = 900007");
    await h.sleep(3_000);
    const unfinished = await h.count(
      `select count(*) from pg_replication_slots
       where slot_name = '${h.config.slotName}' and confirmed_flush_lsn is null`,
    );
    h.check(unfinished === 1, "The slot did not wait for the open transaction");
    await first.query("commit");
    await h.sleep(3_000);
    await second.query("commit");
    h.step("both open transactions committed while the slot was being created");
    await drained;
  } finally {
    await first.end();
    await second.end();
  }
  await h.verify();
  await h.sql("update card set oracle_text = 'after the snapshot' where id = 900008");
  await h.drain();
  await h.expectEqual();
}

export default {
  spec: "section 7",
  proves: "runbook section 8 rebuilds every table, with changes in the gap and transactions open at slot creation",
  run,
} satisfies TestCase;
