#!/bin/bash
set -euo pipefail

: "${CDC_EXCLUDED_TABLES:?must be set in cdc/config.env}"
export CDC_TABLE_EXCLUDE_REGEX="public[.](${CDC_EXCLUDED_TABLES//,/|})"

exec /debezium/run.sh
