{% macro change_log(table, schema='public') %}
  {{ return(source('raw', change_log_name(table, schema))) }}
{% endmacro %}

{% macro change_log_name(table, schema='public') %}
  {{ return(schema ~ '_' ~ table) }}
{% endmacro %}

{% macro source_table(model_name) %}
  {{ return(model_name[4:] if model_name.startswith('stg_') else model_name) }}
{% endmacro %}

{% macro declared_change_log_names() %}
  {% set declared = [] %}
  {% for node in graph.sources.values() if node.source_name == 'raw' %}
    {% do declared.append(node.name) %}
  {% endfor %}
  {{ return(declared) }}
{% endmacro %}

{% macro change_log_names() %}
  {{ return(adapter.dispatch('change_log_names')()) }}
{% endmacro %}

{% macro duckdb__change_log_names() %}
  {% set found = run_query(
    "select table_name from system.information_schema.tables where table_catalog = '"
    ~ env_var('CDC_DUCKDB_LAKE_DATABASE', 'raw') ~ "' and table_schema = '"
    ~ env_var('CDC_ICEBERG_NAMESPACE') ~ "'"
  ) %}
  {{ return(found.columns[0].values() | list) }}
{% endmacro %}

{% macro clickhouse__change_log_names() %}
  {% set namespace_prefix = env_var('CDC_ICEBERG_NAMESPACE') ~ '.' %}
  {% set found = run_query(
    "select name from system.tables where database = '"
    ~ env_var('CDC_CLICKHOUSE_LAKE_DATABASE', 'raw')
    ~ "' settings show_data_lake_catalogs_in_system_tables = 1"
  ) %}
  {% set names = [] %}
  {% for name in found.columns[0].values() if name.startswith(namespace_prefix) %}
    {% do names.append(name[namespace_prefix | length:]) %}
  {% endfor %}
  {{ return(names) }}
{% endmacro %}

{% macro source_columns(table) %}
  {% set columns = [] %}
  {% for name in get_columns_in_query('select * from ' ~ change_log(table)) if not name.startswith('__') %}
    {% do columns.append(name) %}
  {% endfor %}
  {{ return(columns) }}
{% endmacro %}

{% macro quoted(columns) %}
  {% set names = [] %}
  {% for name in columns %}
    {% do names.append(adapter.quote(name)) %}
  {% endfor %}
  {{ return(names | join(', ')) }}
{% endmacro %}
