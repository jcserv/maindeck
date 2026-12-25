{{ config(meta={'primary_key': ['user_id', 'printing_id', 'is_foil']}) }}
{{ current_state(source('raw', 'public_holding')) }}
