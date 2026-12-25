import type { Harness, TestCase } from "./harness/harness";

async function run(h: Harness): Promise<void> {
  const daemon = h.wrapper("daemon");
  await h.waitFor("Debezium to start", 60_000, async () => Boolean(await h.debeziumContainer()));
  daemon.kill();
  await daemon.finished;
  h.check(Boolean(await h.debeziumContainer()), "Debezium stopped with the killed wrapper");

  await h.insertCards(900001, 900002);
  const result = await h.wrapper("cycle").finished;
  h.check(
    result.output.includes("Debezium was running without a wrapper"),
    `No orphan alert in:\n${result.output}`,
  );
  h.check(result.output.includes("Drained through fence"), `No drain in:\n${result.output}`);
  h.check(result.code === 1, `Expected exit 1 so the alert is seen, got ${result.code}`);
  h.check((await h.debeziumContainer()) === null, "Debezium is still running after the cycle");
  await h.verify();
}

export default {
  spec: "section 7",
  proves: "a cycle stops a Debezium left by a killed wrapper, alerts, and still drains",
  run,
} satisfies TestCase;
