{{ config(meta={'primary_key': ['deck_card_id', 'deck_category_id']}) }}
{{ current_state(source('raw', 'public_deck_card_category')) }}
