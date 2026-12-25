{% if execute %}
{% for node in current_state_models() %}
select '{{ node.name }}' as table_name, count(*) as copies
from {{ node.relation_name }}
group by {{ quoted(node.config.meta.primary_key) }}
having count(*) > 1
{{ "union all" if not loop.last }}
{% endfor %}
{% endif %}
