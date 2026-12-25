{% macro current_state_models() %}
  {{ return(graph.nodes.values() | selectattr('resource_type', 'equalto', 'model') | list) }}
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
