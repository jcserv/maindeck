{{ config(meta={'primary_key': ['id']}) }}
{{ current_state(source('raw', 'public_deck_category')) }}
