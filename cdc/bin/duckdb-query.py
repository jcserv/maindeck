import json
import sys

import duckdb

request = json.load(sys.stdin)
try:
    connection = duckdb.connect(request["database"], config=request["config"])
    for statement in request["setup"]:
        connection.execute(statement)
    result = connection.execute(request["sql"])
    names = [column[0] for column in result.description]
    rows = [dict(zip(names, row)) for row in result.fetchall()]
except duckdb.Error as err:
    sys.exit(str(err))
json.dump(rows, sys.stdout)
