import type { Harness, TestCase } from "./harness/harness";

const LIMIT_MS = 2 * 60_000;
const NOTICE_LIMIT_MS = 75_000;

async function run(h: Harness): Promise<void> {
  await h.withTestTable("retyped", "id int primary key, value text", async (table) => {
    await h.sql(`insert into ${table} values (1, '10')`);
    await h.drain();

    const since = new Date().toISOString();
    await h.changeToIncompatibleType(table);
    const cycle = h.wrapper("cycle");
    try {
      await h.waitForEngineFailure(since, LIMIT_MS);
      const ended = await Promise.race([cycle.finished, h.sleep(NOTICE_LIMIT_MS, null)]);
      h.check(ended !== null, "The cycle still waits 75 seconds after the Debezium engine stopped");
      h.check(ended?.code !== 0, "The cycle passed although the sink failed");
      h.check(
        /FAILED Debezium stopped streaming: .*Cannot change column type/.test(cycle.output()),
        `The cycle does not say why it failed:\n${cycle.output().slice(-2000)}`,
      );
      h.check((await h.debeziumContainer()) === null, "The cycle left Debezium running");
      h.check(
        (await h.store.read()).consecutiveFailures === 1,
        "The failure does not count toward the halt",
      );
      h.step("the cycle failed and stopped Debezium");
    } finally {
      cycle.interrupt();
      await cycle.finished;
    }
  });
}

export default {
  spec: "1a and section 7",
  proves: "a cycle fails soon after the sink fails",
  run,
} satisfies TestCase;
