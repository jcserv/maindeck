import type { Harness, TestCase } from "./harness/harness";

const KILLS = 10;

async function run(h: Harness): Promise<void> {
  await h.insertCards(900001, 900001);
  await h.drain();
  const since = (await h.sql("select now()::text"))[0]?.[0];
  const lastSnapshot = async () =>
    (await h.icebergSnapshots("public_card")).at(-1)?.["sequence-number"];
  const writer = await h.startWriter(50);
  let written = 0;
  try {
    for (let kill = 1; kill <= KILLS; kill += 1) {
      const before = await lastSnapshot();
      const cycle = h.wrapper("cycle");
      let container: string | null = null;
      await h.waitFor("Debezium to start", 60_000, async () => {
        container = await h.debeziumContainer();
        return container !== null;
      }, 200);
      const afterCommit = kill % 2 === 1;
      if (afterCommit) {
        await h.waitFor("an Iceberg commit", 120_000, async () => (await lastSnapshot()) !== before, 25);
      } else {
        await h.sleep(5_000 + Math.random() * 12_000);
      }
      await h.compose("kill", "debezium").catch(() => "");
      const result = await cycle.finished;
      h.step(
        `kill ${kill} ${afterCommit ? "right after a commit" : "at a random moment"}: cycle exit ${result.code}`,
      );
      await h.resume();
    }
  } finally {
    written = await writer.stop();
  }
  await h.drain();
  await h.verify();

  const [log] = await h.clickhouse(`
    select toString(count()), toString(count() - uniqExact(id, __op, __source_lsn, oracle_text))
    from ${h.changeLog("clickhouse", "public_card")}
    where id >= 910000 and __ts_ms > parseDateTime64BestEffort('${since}', 6)`);
  h.step(`${written} cards written; the log holds ${log?.[1]} duplicates in ${log?.[0]} rows`);
}

export default {
  spec: "4",
  proves: "ten SIGKILLs under a writer lose nothing and leave no duplicate in the views",
  run,
} satisfies TestCase;
