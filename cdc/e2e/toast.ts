import type { Harness, TestCase } from "./harness/harness";

async function run(h: Harness): Promise<void> {
  await h.sql(`
    insert into "user" (id, email, updated_at, username, date_of_birth, name)
      values ('cdc-test-a', 'cdc-test-a@example.com', now(), 'cdc_test_a', '2000-01-01', 'CDC test A');
    insert into deck (id, user_id, name, updated_at) values ('cdc-test-d1', 'cdc-test-a', 'CDC test', now());
    insert into deck_revision (id, deck_id, user_id, changes, updated_at)
      select 'cdc-test-toast', 'cdc-test-d1', 'cdc-test-a',
        jsonb_agg(md5(random()::text)), now() from generate_series(1, 20000)`);
  const stored = await h.count(
    "select pg_column_size(changes) from deck_revision where id = 'cdc-test-toast'",
  );
  h.check(stored > 100_000, `The value is only ${stored} bytes, so it is not stored out of line`);
  await h.drain();

  await h.sql("update deck_revision set updated_at = now() + interval '1 day' where id = 'cdc-test-toast'");
  await h.drain();
  await h.verify();
  const updates = await h.logCount(
    "public_deck_revision",
    "id = 'cdc-test-toast' and __op = 'u' and length(changes) < 100000",
  );
  h.check(updates === 0, `${updates} update rows lost the unchanged large value`);
}

export default {
  spec: "3",
  proves: "an update beside a large unchanged jsonb keeps the jsonb and leaves no placeholder",
  run,
} satisfies TestCase;
