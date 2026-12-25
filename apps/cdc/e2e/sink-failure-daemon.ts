import type { Harness, TestCase } from "./harness/harness";

// The daemon commits every 5 minutes.
const COMMIT_LIMIT_MS = 7 * 60_000;
const NOTICE_LIMIT_MS = 75_000;

async function run(h: Harness): Promise<void> {
  await h.withTestTable("retyped", "id int primary key, value text", async (table) => {
    await h.sql(`insert into ${table} values (1, '10')`);
    await h.drain();

    const since = new Date().toISOString();
    await h.changeToIncompatibleType(table);
    const daemon = h.wrapper("daemon");
    try {
      await h.waitForEngineFailure(since, COMMIT_LIMIT_MS);
      const ended = await Promise.race([daemon.finished, h.sleep(NOTICE_LIMIT_MS, null)]);
      h.check(
        ended !== null,
        "The daemon still runs 75 seconds after the Debezium engine stopped",
      );
      h.check(ended?.code !== 0, "The daemon exited 0 although the sink failed");
      h.check(
        /ALERT debezium: Debezium stopped streaming: .*Cannot change column type/.test(
          daemon.output(),
        ),
        `The daemon did not alert with the reason:\n${daemon.output().slice(-2000)}`,
      );
      h.check((await h.debeziumContainer()) === null, "The daemon left Debezium running");
      h.step("the daemon alerted, stopped Debezium, and exited");
    } finally {
      daemon.interrupt();
      await daemon.finished;
    }
  });
}

export default {
  spec: "section 7",
  proves: "the daemon notices that the sink failed",
  run,
} satisfies TestCase;
