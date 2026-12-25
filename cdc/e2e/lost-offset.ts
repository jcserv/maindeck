import type { Harness, TestCase } from "./harness/harness";

async function run(h: Harness): Promise<void> {
  await h.insertCards(900001, 900005);
  await h.drain();
  const before = await h.logCount("public_card", "__op = 'r'");

  const block = (await h.runbookBlocks(8)).find(({ code }) => code.includes("--entrypoint rm"));
  await h.runRunbookBlock(block, "bash", "offsets-");
  await h.sql("update card set oracle_text = 'after the loss' where id = 900001");
  await h.sql("delete from card where id = 900002");
  await h.drain();

  const after = await h.logCount("public_card", "__op = 'r'");
  h.check(after === before, `Debezium took a new snapshot: ${after - before} snapshot rows of card`);
  await h.verify();
}

export default {
  spec: "section 7",
  proves: "a lost offset file resumes from the slot without a new snapshot",
  run,
} satisfies TestCase;
