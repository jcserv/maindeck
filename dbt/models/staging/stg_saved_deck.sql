{{ config(meta={'primary_key': ['user_id', 'deck_id']}) }}
{{ current_state(source('raw', 'public_saved_deck')) }}
