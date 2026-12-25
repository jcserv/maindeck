{% if execute %}
{% set prefix = change_log_name('') %}
{% set models = {} %}
{% for node in current_state_models() %}
  {% do models.update({source_table(node.name): node.relation_name}) %}
{% endfor %}
{% set problems = [] %}
{% for name in change_log_names() if name.startswith(prefix) %}
  {% set table = name[prefix | length:] %}
  {% if table not in models %}
    {% do problems.append(table ~ ': captured but has no model') %}
  {% elif get_columns_in_query('select * from ' ~ models[table]) | sort != source_columns(table) | sort %}
    {% do problems.append(table ~ ': view columns are stale, run dbt') %}
  {% endif %}
{% endfor %}
{% do problems and log(problems | join('\n'), info=True) %}
select '' as problem where 1 = 0
{% for problem in problems %}
union all select '{{ problem }}' as problem
{% endfor %}
{% endif %}
