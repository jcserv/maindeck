{% macro current_state_models() %}
  {% set models = [] %}
  {% for node in graph.nodes.values() if node.resource_type == 'model' and node.config.meta.get('primary_key') %}
    {% do models.append(node) %}
  {% endfor %}
  {{ return(models) }}
{% endmacro %}

{% macro contains_text(column, needle) %}
  {{ return(adapter.dispatch('contains_text')(column, needle)) }}
{% endmacro %}

{% macro duckdb__contains_text(column, needle) %}
  {{ return("contains(cast(" ~ column ~ " as varchar), '" ~ needle ~ "')") }}
{% endmacro %}

{% macro clickhouse__contains_text(column, needle) %}
  {{ return("position(toString(" ~ column ~ "), '" ~ needle ~ "') > 0") }}
{% endmacro %}
