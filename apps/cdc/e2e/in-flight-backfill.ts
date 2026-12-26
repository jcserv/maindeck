import type { Harness, TestCase } from "./harness/harness";

async function run(h: Harness): Promise<void> {
  await h.insertCards(900001, 900004);
  await h.drain();
  await h.verify();

  const open = await h.connect();
  try {
    await open.query("begin");
    await open.query("update card set oracle_text = 'committed later' where id = 900001");
    await open.query("delete from card where id = 900002");
    await open.query("update card set id = 900005 where id = 900003");
    await h.backfill("card");
    await h.expectEqual();
    await open.query("commit");
  } finally {
    await open.end();
  }
  await h.drain();
  await h.expectEqual();
  await h.expectInViews(
    "select oracle_text from {schema}.stg_card where id between 900001 and 900005 order by id",
    [["committed later"], ["v0"], ["v0"]],
  );
}

export default {
  spec: "3 and section 5",
  proves: "a transaction open across a whole backfill wins over the older values the backfill read",
  run,
} satisfies TestCase;
