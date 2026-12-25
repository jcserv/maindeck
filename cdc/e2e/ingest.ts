import type { Harness, TestCase } from "./harness/harness";

const FIRST = 930_000;
const CARDS = 20_000;
const BATCH = 500;

async function run(h: Harness): Promise<void> {
  const measure = async () => {
    const tables = await Promise.all(
      ["public_card", "public_printing"].map((table) => h.icebergSnapshots(table)),
    );
    return {
      commits: tables.reduce((total, snapshots) => total + snapshots.length, 0),
      bytes: tables.reduce(
        (total, snapshots) => total + Number(snapshots.at(-1)?.summary["total-files-size"] ?? 0),
        0,
      ),
    };
  };

  for (const pass of ["insert", "update"]) {
    const before = await measure();
    for (let first = FIRST; first < FIRST + CARDS; first += BATCH) {
      const last = first + BATCH - 1;
      if (pass === "insert") {
        await h.insertCards(first, last);
        await h.sql(`
          insert into printing (id, card_id, scryfall_id, set_code, set_name, collector_number, image_uri, price_usd)
          select c * 3 + p, c, 'cdc-test-' || c || '-' || p, 'tst', 'Test', p::text, 'https://example.com', 1.25
          from generate_series(${first}, ${last}) c, generate_series(0, 2) p`);
      } else {
        await h.sql(`
          begin;
          update card set version = 'v2', updated_at = now() where id between ${first} and ${last};
          update printing set price_usd = price_usd + 0.01 where card_id between ${first} and ${last};
          commit;`);
      }
    }
    const { seconds } = await h.drain();
    const after = await measure();
    h.step(
      `${pass}: ${CARDS} cards and ${CARDS * 3} printings drained in ${seconds}s, ` +
        `${after.commits - before.commits} commits, ${((after.bytes - before.bytes) / 1e6).toFixed(1)} MB`,
    );
    h.check(seconds < 15 * 60, `Catch-up took ${seconds}s, over the 15 minute limit`);
    await h.verify();
  }
}

export default {
  spec: "6",
  proves: "a synthetic ingest of 20,000 cards and 60,000 printings in 500-card batches is caught up in time",
  run,
} satisfies TestCase;
