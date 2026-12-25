import json
import os
import sys

import duckdb

lake = os.environ.get("CDC_DUCKDB_LAKE_DATABASE", "iceberg")
key_id = os.environ.get("CDC_LOCAL_S3_KEY_ID", "maindeck")
secret = os.environ["CDC_LOCAL_S3_SECRET"].replace("'", "''")

con = duckdb.connect(sys.argv[1], read_only=True)
con.execute("INSTALL httpfs; LOAD httpfs; INSTALL iceberg; LOAD iceberg")
con.execute(
    "CREATE TEMPORARY SECRET cdc_storage (TYPE s3, ENDPOINT 'localhost:9000', URL_STYLE 'path', "
    f"USE_SSL false, REGION 'us-east-1', KEY_ID '{key_id}', SECRET '{secret}')"
)
con.execute(
    f"ATTACH 's3://warehouse/' AS {lake} (TYPE iceberg, READ_ONLY, ENDPOINT 'http://localhost:8181', "
    "AUTHORIZATION_TYPE 'none', ACCESS_DELEGATION_MODE 'none')"
)

results = []
for sql in json.load(sys.stdin):
    try:
        results.append({"rows": con.execute(sql).fetchall()})
    except duckdb.Error as error:
        results.append({"error": str(error)})
json.dump(results, sys.stdout)
