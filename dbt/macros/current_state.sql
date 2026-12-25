{% macro reset_lsn(table) -%}
  (select coalesce(max(effective_lsn), 0) from {{ change_log('table_event', 'cdc') }} where table_name = '{{ table }}')
{%- endmacro %}

{% macro reset_arrival(table) -%}
  (select min(__ts_ms) from {{ change_log('table_event', 'cdc') }} where table_name = '{{ table }}' and effective_lsn = {{ reset_lsn(table) }})
{%- endmacro %}

{% macro row_kind(relation) -%}
  {% set has_snapshot = '__source_snapshot' in get_columns_in_query('select * from ' ~ relation) -%}
  case
    when __op <> 'r' then 'streamed'
    when {{ "__source_snapshot = 'incremental'" if has_snapshot else '1 = 0' }} then 'incremental'
    else 'initial'
  end
{%- endmacro %}

{% macro live_rows(table, relation=none) %}
  {% set relation = relation or change_log(table) %}
  {# Debezium leaves source.lsn null on incremental snapshot rows, and an in-flight transaction streams after a snapshot with a lower LSN, so arrival time decides between kinds. #}
  select *
  from (select *, {{ row_kind(relation) }} as __kind from {{ relation }}) as changes
  where (__kind <> 'incremental' and __source_lsn >= {{ reset_lsn(table) }})
    or (__kind = 'incremental' and coalesce(__ts_ms > {{ reset_arrival(table) }}, 1 = 1))
{% endmacro %}

{% macro current_state(relation) %}
  {% if execute %}
    {% set table = source_table(model.name) %}
    {% set primary_key = quoted(model.config.meta.primary_key) %}
    {% set available = change_log_names() %}
    {% if change_log_name('table_event', 'cdc') not in available %}
      {{ exceptions.raise_compiler_error(
        "No change log for cdc.table_event in namespace " ~ env_var('CDC_ICEBERG_NAMESPACE')
        ~ ". Insert a row into cdc.table_event so the sink creates it, otherwise later truncates would be ignored."
      ) }}
    {% endif %}
    {% if change_log_name(table) not in available %}
      {% do exceptions.warn("No change log for " ~ table ~ " yet; creating an empty view. Run dbt again once the table has rows.") %}
      select
        {% for name in model.config.meta.primary_key %}'' as {{ adapter.quote(name) }}{{ ", " if not loop.last }}{% endfor %}
      where 1 = 0
    {% else %}
      with live as (
        {{ live_rows(table, relation) }}
      ), latest_per_kind as (
        select *, row_number() over (
          partition by {{ primary_key }}, __kind
          order by __source_lsn desc, case when __kind <> 'streamed' then __ts_ms end desc, __ts_ms
        ) as __kind_rank
        from live
      ), ranked as (
        select *, row_number() over (
          partition by {{ primary_key }}
          order by __ts_ms desc, case when __kind = 'streamed' then 1 else 0 end desc
        ) as __rank
        from latest_per_kind
        where __kind_rank = 1
      )
      select {{ quoted(source_columns(table)) }}
      from ranked
      where __rank = 1 and __op <> 'd'
    {% endif %}
  {% endif %}
{% endmacro %}
