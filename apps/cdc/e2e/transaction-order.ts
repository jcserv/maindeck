import type { Harness, TestCase } from "./harness/harness";

async function run(h: Harness): Promise<void> {
  await h.insertCards(900001, 900004);
  await h.drain();
  await h.sql(`
    begin;
    update card set oracle_text = 'one' where id = 900001;
    update card set oracle_text = 'two' where id = 900001;
    update card set oracle_text = 'three' where id = 900001;
    update card set oracle_text = 'four' where id = 900001;
    update card set oracle_text = 'five' where id = 900001;
    delete from card where id = 900002;
    insert into card (id, name, name_slug, main_type, oracle_text, updated_at)
      values (900002, 'CDC test again', 'cdc-test-again', 'Land', 'reinserted', now());
    update card set oracle_text = 'changed, then deleted' where id = 900003;
    delete from card where id = 900003;
    savepoint discarded;
    update card set oracle_text = 'rolled back' where id = 900004;
    rollback to savepoint discarded;
    insert into printing (id, card_id, scryfall_id, set_code, set_name, collector_number, image_uri)
      values (900001, 900001, 'cdc-test-p1', 'tst', 'Test', '1', 'https://example.com/1');
    commit;`);
  await h.drain();
  await h.verify();
  await h.expectInViews(
    "select oracle_text from {schema}.stg_card where id between 900001 and 900004 order by id",
    [["five"], ["reinserted"], ["v0"]],
  );
}

export default {
  spec: "3",
  proves: "the last change to a row inside one transaction wins",
  run,
} satisfies TestCase;
