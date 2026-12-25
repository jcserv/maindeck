import type { Harness, TestCase } from "./harness/harness";

const UNREACHABLE = { CDC_CATALOG_URI: "http://127.0.0.1:9" };

async function run(h: Harness): Promise<void> {
  await h.insertCards(900001, 900003);
  for (let failure = 1; failure <= 3; failure += 1) {
    const cycle = h.wrapper("cycle", UNREACHABLE);
    const result = await Promise.race([cycle.finished, h.sleep(5 * 60_000, null)]);
    if (!result) {
      cycle.interrupt();
      await cycle.finished;
      throw new Error("Debezium did not stop within 5 minutes with an unreachable catalog");
    }
    h.check(result.code !== 0, "A cycle passed with an unreachable catalog");
    const { consecutiveFailures } = await h.store.read();
    h.check(consecutiveFailures === failure, `Expected ${failure} failures, got ${consecutiveFailures}`);
    h.step(`failure ${failure} in ${result.seconds}s`);
  }

  const halted = await h.wrapper("cycle").finished;
  h.check(
    halted.code !== 0 && halted.output.includes("Pipeline halted after 3 failed cycles"),
    `The fourth cycle was not refused:\n${halted.output}`,
  );
  h.check((await h.debeziumContainer()) === null, "The halted pipeline started Debezium");

  await h.resume();
  await h.drain();
  await h.verify();
}

export default {
  spec: "section 7",
  proves: "three failed cycles halt the pipeline, and pnpm cdc:resume recovers without losing changes",
  run,
} satisfies TestCase;
