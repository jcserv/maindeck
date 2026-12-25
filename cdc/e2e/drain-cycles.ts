import type { Harness, TestCase } from "./harness/harness";

const CYCLES = 20;

async function run(h: Harness): Promise<void> {
  await h.insertCards(900001, 900001);
  await h.rebuildViews();
  for (let cycle = 1; cycle <= CYCLES; cycle += 1) {
    if (cycle % 2 === 1) {
      const writer = await h.startWriter(200);
      try {
        await h.drain();
      } finally {
        await writer.stop();
      }
    } else {
      await h.drain();
    }
    const fence = (await h.store.read()).lastFence?.id;
    const query = (warehouse: "clickhouse" | "duckdb") =>
      `select count(*) > 0 from ${h.changeLog(warehouse, "cdc_heartbeat")} where id = ${fence}`;
    const [duckdb] = await h.duckdb([query("duckdb")]);
    const [clickhouse] = await h.clickhouse(query("clickhouse"));
    h.check(
      Boolean(Number(clickhouse?.[0])) && duckdb !== undefined && "rows" in duckdb && String(duckdb.rows[0]?.[0]) === "true",
      `Fence ${fence} of cycle ${cycle} is missing: ClickHouse ${String(clickhouse)}, DuckDB ${JSON.stringify(duckdb)}`,
    );
    h.step(`cycle ${cycle} (${cycle % 2 === 1 ? "writer running" : "idle"}): fence ${fence} is in both`);
    // Cycle numbers divisible by 4 are idle, so everything written before them has drained.
    if (cycle % 4 === 0) await h.expectEqual();
  }
}

export default {
  spec: "7",
  proves: "20 cycles, half under a writer and half idle, exit by themselves with their fence in both warehouses",
  run,
} satisfies TestCase;
