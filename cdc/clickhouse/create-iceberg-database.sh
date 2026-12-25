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
    settings="catalog_credential = '${CDC_CATALOG_READ_TOKEN}', vended_credentials = true"
    ;;
  *)
    echo "CDC_CATALOG must be local or basin, got '$CDC_CATALOG'" >&2
    exit 1
    ;;
esac

clickhouse-client --user "$CLICKHOUSE_USER" --password "$CLICKHOUSE_PASSWORD" --multiquery <<SQL
SET allow_database_iceberg = 1;
DROP DATABASE IF EXISTS iceberg;
CREATE DATABASE iceberg
ENGINE = DataLakeCatalog($engine_args)
SETTINGS catalog_type = 'rest', warehouse = '${CDC_CATALOG_WAREHOUSE}', $settings;
SQL
