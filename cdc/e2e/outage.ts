import type { Harness, TestCase } from "./harness/harness";

const CHANGES = 36_000;

async function run(h: Harness): Promise<void> {
  await h.insertCards(920001, 921000);
  await h.drain();
  const [start] = await h.sql("select pg_current_wal_lsn()::text");
  const writer = await h.connect();
  try {
    for (let batch = 0; batch < CHANGES / 1000; batch += 1) {
      await writer.query(
        `update card set oracle_text = 'outage ${batch}', updated_at = now() where id between 920001 and 921000`,
      );
    }
  } finally {
    await writer.end();
  }
  const [wal] = await h.sql(
    `select pg_size_pretty(pg_wal_lsn_diff(pg_current_wal_lsn(), '${start?.[0]}'))`,
  );
  h.step(`${CHANGES} changes while Debezium was down wrote ${wal?.[0]} of WAL`);
  const { seconds } = await h.drain();
  h.step(`caught up in ${seconds}s`);
  h.check(seconds < 15 * 60, `Catch-up took ${seconds}s, over the 15 minute limit`);
  await h.verify();
}

export default {
  spec: "5",
  proves: "36,000 changes (an hour at 10 per second, written without the hour's wait) are caught up in time",
  run,
} satisfies TestCase;
