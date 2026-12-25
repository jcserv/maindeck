#!/bin/bash
set -euo pipefail

: "${CDC_EXCLUDED_TABLES:?must be set in apps/cdc/config.env}"
export CDC_TABLE_EXCLUDE_REGEX="public[.](${CDC_EXCLUDED_TABLES//,/|})"

if [[ "$QUARKUS_PROFILE" == basin ]]; then
  : "${CDC_CATALOG_TOKEN:?is required when CDC_CATALOG is basin}"
  if [[ "$CDC_CATALOG_URI" != https://* || "$CDC_CATALOG_WAREHOUSE" == s3://* ]]; then
    echo "CDC_CATALOG_URI and CDC_CATALOG_WAREHOUSE must be set to Basin values when CDC_CATALOG is basin" >&2
    exit 1
  fi
fi

exec /debezium/run.sh
