{% if execute %}
{% set available = change_log_names() %}
select table_name
from (
  select '' as table_name where 1 = 0
  {% for node in current_state_models() if change_log_name(source_table(node.name)) in available %}
  {% set table = source_table(node.name) %}
  {% set primary_key = quoted(node.config.meta.primary_key) %}
  union all
  select '{{ table }}' as table_name
  from {{ node.relation_name }}
  inner join (
    select {{ primary_key }}
    from ({{ live_rows(table) }}) as live
    group by {{ primary_key }}
    having max(case when __op = 'd' then __source_lsn else -1 end)
      > max(case when __op in ('c', 'u') then __source_lsn else -1 end)
  ) as gone using ({{ primary_key }})
  union all
  select '{{ table }}' as table_name
  from {{ node.relation_name }}
  where ({{ primary_key }}) not in (
    select {{ primary_key }} from ({{ live_rows(table) }}) as live
  )
  {% endfor %}
) as offending
{% endif %}
