{% if execute %}
{% for node in current_state_models() %}
{% set relation = node.relation_name %}
select '{{ source_table(node.name) }}' as table_name
from {{ relation }}
where {% for column in get_columns_in_query('select * from ' ~ relation) -%}
  {{ contains_text(adapter.quote(column), '__debezium_unavailable_value') }}{{ " or " if not loop.last }}
{%- endfor %}
{{ "union all" if not loop.last }}
{% endfor %}
{% endif %}
