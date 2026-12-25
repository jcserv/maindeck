{% macro iceberg_namespace() %}
  {% set instance = env_var('CDC_INSTANCE', '') %}
  {% set pipeline = env_var('CDC_SOURCE', 'docker') ~ ('_' ~ instance if instance else '') %}
  {{ return(env_var('CDC_ICEBERG_NAMESPACE', 'maindeck_' ~ pipeline)) }}
{% endmacro %}

{% macro change_log(table, schema='public') %}
  {{ return(adapter.dispatch('change_log')(change_log_name(table, schema))) }}
{% endmacro %}

{% macro change_log_name(table, schema='public') %}
  {{ return(schema ~ '_' ~ table) }}
{% endmacro %}

{% macro duckdb__change_log(name) %}
  {{ return(api.Relation.create(
    database=env_var('CDC_DUCKDB_LAKE_DATABASE', 'iceberg'),
    schema=iceberg_namespace(),
    identifier=name
  )) }}
{% endmacro %}

{% macro clickhouse__change_log(name) %}
  {{ return(api.Relation.create(
    schema=env_var('CDC_CLICKHOUSE_LAKE_DATABASE', 'iceberg'),
    identifier=iceberg_namespace() ~ '.' ~ name
  )) }}
{% endmacro %}

{% macro change_log_names() %}
  {{ return(adapter.dispatch('change_log_names')()) }}
{% endmacro %}

{% macro duckdb__change_log_names() %}
  {% set found = run_query(
    "select table_name from system.information_schema.tables where table_catalog = '"
    ~ env_var('CDC_DUCKDB_LAKE_DATABASE', 'iceberg') ~ "' and table_schema = '"
    ~ iceberg_namespace() ~ "'"
  ) %}
  {{ return(found.columns[0].values() | list) }}
{% endmacro %}

{% macro clickhouse__change_log_names() %}
  {% set namespace_prefix = iceberg_namespace() ~ '.' %}
  {% set found = run_query(
    "select name from system.tables where database = '"
    ~ env_var('CDC_CLICKHOUSE_LAKE_DATABASE', 'iceberg')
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
