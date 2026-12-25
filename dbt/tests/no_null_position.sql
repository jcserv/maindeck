{% if execute %}
{% set declared = declared_change_log_names() %}
{% set names = change_log_names() | select('in', declared) | list %}
{% for name in names %}
{% set relation = source('raw', name) %}
select '{{ name }}' as table_name, count(*) as null_positions
from (select *, {{ row_kind(relation) }} as __kind from {{ relation }}) as changes
where __ts_ms is null or (__source_lsn is null and __kind <> 'incremental')
having count(*) > 0
{{ "union all" if not loop.last }}
{% endfor %}
{% endif %}
