import type { Harness, TestCase } from "./harness/harness";

const SEED = `
  insert into "user" (id, email, updated_at, username, date_of_birth, name) values
    ('cdc-test-a', 'cdc-test-a@example.com', now(), 'cdc_test_a', '2000-01-01', 'CDC test A'),
    ('cdc-test-b', 'cdc-test-b@example.com', now(), 'cdc_test_b', '2000-01-01', 'CDC test B');
  insert into card (id, name, name_slug, main_type, cmc, colors, color_identity, keywords, games, legalities, reserved, updated_at) values
    (900001, 'CDC test one', 'cdc-test-one', 'Creature', 2.5, array['W', 'U'], array['W'], array['Flying', 'Quote " and, comma'], null, '{"modern": "legal", "n": 1.50, "nested": {"b": [1, null], "a": "\u00e9"}}', true, '2026-01-02 03:04:05.678'),
    (900002, 'CDC test two', 'cdc-test-two', 'Land', null, null, '{}', array[''], array['paper'], '{}', false, '1999-12-31 23:59:59.999'),
    (900003, 'CDC test three', 'cdc-test-three', 'Unknown', 0, default, default, default, default, default, false, now());
  insert into printing (id, card_id, scryfall_id, set_code, set_name, collector_number, image_uri, finishes, price_usd, price_eur, rarity) values
    (900001, 900001, 'cdc-test-p1', 'tst', 'Test', '1', 'https://example.com/1', array['foil'], 0.10, 12345.67, 'Mythic'),
    (900002, 900002, 'cdc-test-p2', 'tst', 'Test', '2', 'https://example.com/2', null, null, -1, null);
  insert into card_tokens (id, card_id, token_name, token_scryfall_id) values
    (900001, 900001, 'CDC test token', 'cdc-test-t1'), (900002, 900001, 'CDC test token 2', 'cdc-test-t2');
  insert into deck (id, user_id, name, description, manual_bracket, released_at, updated_at) values
    ('cdc-test-d1', 'cdc-test-a', 'CDC test deck', E'line one\\nline "two"', 3, '2026-02-28', now()),
    ('cdc-test-d2', 'cdc-test-b', 'CDC test deck 2', '', null, null, now());
  insert into deck_category (id, deck_id, name) values
    ('cdc-test-c1', 'cdc-test-d1', 'Ramp'), ('cdc-test-c2', 'cdc-test-d1', 'Removal');
  insert into deck_card (id, deck_id, card_id, quantity, printing_id, updated_at) values
    ('cdc-test-dc1', 'cdc-test-d1', 900001, 4, 900001, now()), ('cdc-test-dc2', 'cdc-test-d1', 900002, 1, null, now());
  insert into deck_card_category (deck_card_id, deck_category_id, position) values
    ('cdc-test-dc1', 'cdc-test-c1', 0), ('cdc-test-dc1', 'cdc-test-c2', 1);
  insert into deck_like (user_id, deck_id) values ('cdc-test-a', 'cdc-test-d2'), ('cdc-test-b', 'cdc-test-d1');
  insert into saved_deck (user_id, deck_id) values ('cdc-test-a', 'cdc-test-d2'), ('cdc-test-b', 'cdc-test-d1');
  insert into follow (follower_id, following_id) values ('cdc-test-a', 'cdc-test-b'), ('cdc-test-b', 'cdc-test-a');
  insert into deck_proposal (id, deck_id, proposer_id, changes, updated_at) values
    ('cdc-test-pr1', 'cdc-test-d1', 'cdc-test-b', '[{"op": "add", "quantity": 1}]', now()),
    ('cdc-test-pr2', 'cdc-test-d1', 'cdc-test-b', '[]', now());
  insert into deck_revision (id, deck_id, user_id, changes, updated_at) values
    ('cdc-test-r1', 'cdc-test-d1', 'cdc-test-a', '{"cards": []}', now()),
    ('cdc-test-r2', 'cdc-test-d1', 'cdc-test-a', 'null', now());
  insert into holding (user_id, printing_id, is_foil, state, quantity, notes, updated_at) values
    ('cdc-test-a', 900001, true, 'OWNED', 2, 'mint', now()), ('cdc-test-a', 900002, false, 'WISHLIST', 1, null, now());
  insert into ingest_deck_failure (id, source, external_id, reason, details, last_seen_at) values
    (900001, 'cdc-test', '1', 'reason', '{"a": 1}', now()), (900002, 'cdc-test', '2', 'reason', '{}', now());`;

const CHANGE = `
  update card set color_identity = null, keywords = null, cmc = null, updated_at = now() where id = 900001;
  update card set id = 900004 where id = 900003;
  update printing set price_usd = null, price_eur = 0, finishes = '{}', rarity = 'Bonus' where id = 900001;
  update card_tokens set id = 900003, token_name = 'moved' where id = 900001;
  update deck set manual_bracket = null, released_at = '1993-08-05', description = null, visibility = 'PUBLIC' where id = 'cdc-test-d1';
  update deck_category set sort_order = 9 where id = 'cdc-test-c1';
  update deck_card set zone = 'SIDEBOARD', printing_id = null where id = 'cdc-test-dc1';
  update deck_card_category set position = 5 where deck_category_id = 'cdc-test-c1';
  update deck_like set created_at = '2020-01-01' where user_id = 'cdc-test-a';
  update saved_deck set created_at = '2020-01-01' where user_id = 'cdc-test-a';
  update follow set created_at = '2020-01-01' where follower_id = 'cdc-test-a';
  update deck_proposal set status = 'APPROVED', resolved_at = now() where id = 'cdc-test-pr1';
  update deck_revision set changes = '{"cards": [1]}' where id = 'cdc-test-r1';
  update holding set is_foil = false, state = 'WISHLIST', notes = null where printing_id = 900001;
  update ingest_deck_failure set resolved = true, details = '[]' where id = 900001;
  delete from card_tokens where id = 900002;
  delete from deck_card_category where deck_category_id = 'cdc-test-c2';
  delete from deck_category where id = 'cdc-test-c2';
  delete from deck_like where user_id = 'cdc-test-b';
  delete from saved_deck where user_id = 'cdc-test-b';
  delete from follow where follower_id = 'cdc-test-b';
  delete from deck_proposal where id = 'cdc-test-pr2';
  delete from deck_revision where id = 'cdc-test-r2';
  delete from holding where printing_id = 900002;
  delete from deck_card where id = 'cdc-test-dc2';
  delete from printing where id = 900002;
  delete from card where id = 900002;
  delete from ingest_deck_failure where id = 900002;
  delete from deck where id = 'cdc-test-d2';`;

async function run(h: Harness): Promise<void> {
  await h.withTestTable(
    "defaults",
    "id int primary key, note text default 'default note', amount int default 7",
    async (table) => {
      await h.sql(SEED);
      await h.sql(`insert into ${table} values (1, default, default), (2, null, null), (3, 'x', 1)`);
      await h.drain();
      const seeded = await h.verify();
      const empty = seeded.filter(({ table: name, counts }) => counts.postgres === 0 && name !== "cdc.signal");
      h.check(empty.length === 0, `Tables without test rows: ${empty.map(({ table: name }) => name).join(", ")}`);

      await h.sql(CHANGE);
      await h.sql(`update ${table} set note = null, amount = null where id = 3`);
      await h.sql(`update ${table} set id = 10 where id = 1`);
      await h.drain();
      await h.verify();
      await h.expectInViews(
        `select note, case when amount = 7 then 'seven' when amount is not null then 'other' end
         from {schema}.stg_${table} order by id`,
        [
          [null, null],
          [null, null],
          ["default note", "seven"],
        ],
      );
      await h.deleteTestRows();
      await h.drain();
      await h.expectEqual();
    },
  );
}

export default {
  spec: "3",
  proves: "insert, update, delete, primary key change and explicit null arrive for every captured table",
  run,
} satisfies TestCase;
