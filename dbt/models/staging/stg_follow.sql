{{ config(meta={'primary_key': ['follower_id', 'following_id']}) }}
{{ current_state(source('raw', 'public_follow')) }}
