#!/bin/bash
set -euo pipefail

case "$CDC_CATALOG" in
  local)
    engine_args="'${CDC_CATALOG_URI}/v1', 'maindeck', 'maindeck-local'"
    settings="storage_endpoint = 'http://minio:9000/warehouse'"
    ;;
  basin)
    : "${CDC_CATALOG_READ_TOKEN:?is required when CDC_CATALOG is basin}"
    if [[ "$CDC_CATALOG_URI" != https://* || "$CDC_CATALOG_WAREHOUSE" == s3://* ]]; then
      echo "CDC_CATALOG_URI and CDC_CATALOG_WAREHOUSE must be set to Basin values when CDC_CATALOG is basin, got '$CDC_CATALOG_URI' and '$CDC_CATALOG_WAREHOUSE'" >&2
      exit 1
    fi
    engine_args="'${CDC_CATALOG_URI}'"
    settings="auth_header = 'Authorization: Bearer ${CDC_CATALOG_READ_TOKEN}', vended_credentials = true"
    ;;
  *)
    echo "CDC_CATALOG must be local or basin, got '$CDC_CATALOG'" >&2
    exit 1
    ;;
esac

database="${CDC_CLICKHOUSE_LAKE_DATABASE:-raw}"
drop_sql="DROP DATABASE IF EXISTS \`${database}\`"
create_sql="CREATE DATABASE \`${database}\`
ENGINE = DataLakeCatalog($engine_args)
SETTINGS catalog_type = 'rest', warehouse = '${CDC_CATALOG_WAREHOUSE}', $settings"

if [[ -n "${CDC_CLICKHOUSE_HOST:-}" ]]; then
  : "${CDC_CLICKHOUSE_PASSWORD:?is required when CDC_CLICKHOUSE_HOST is set}"
  scheme=http
  if [[ "${CDC_CLICKHOUSE_SECURE:-false}" == "true" ]]; then scheme=https; fi
  url="${scheme}://${CDC_CLICKHOUSE_HOST}:${CDC_CLICKHOUSE_PORT:-8123}/?allow_database_iceberg=1"
  run_sql() {
    curl --silent --show-error --fail-with-body --max-time 60 \
      --config <(printf 'user = "%s:%s"\n' "${CDC_CLICKHOUSE_USER:-maindeck}" "$CDC_CLICKHOUSE_PASSWORD") \
      --data-binary "$1" "$url"
  }
else
  run_sql() {
    clickhouse-client --user "$CLICKHOUSE_USER" --password "$CLICKHOUSE_PASSWORD" \
      --allow_database_iceberg=1 --query "$1"
  }
fi

engine="$(run_sql "SELECT engine FROM system.databases WHERE name = '${database}'")"
if [[ -n "$engine" && "$engine" != "DataLakeCatalog" ]]; then
  echo "Database '${database}' has engine ${engine}, not DataLakeCatalog, so it will not be dropped; set CDC_CLICKHOUSE_LAKE_DATABASE to another name" >&2
  exit 1
fi

run_sql "$drop_sql"
run_sql "$create_sql"
