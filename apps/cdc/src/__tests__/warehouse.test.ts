import type { DuckDbRequest } from "@maindeck/adapter-motherduck/client";
import { describe, expect, it } from "vitest";
import {
  createClickHouseWarehouse,
  createDuckDbWarehouse,
} from "#cdc/warehouse";

describe("createClickHouseWarehouse", () => {
  const settings = {
    url: "http://localhost:8123/",
    user: "reader",
    password: "secret",
    lakeDatabase: "raw",
  };
  const respondingWith = (respond: () => Response) =>
    createClickHouseWarehouse(settings, "maindeck_docker_a", async () =>
      respond(),
    );
  const rows = (...data: unknown[]) => respondingWith(() => Response.json({ data }));

  it("sends a read-only query for its own namespace", async () => {
    let seen: { url: URL; init: RequestInit | undefined } | undefined;
    const warehouse = createClickHouseWarehouse(
      settings,
      "maindeck_docker_a",
      async (url, init) => {
        seen = { url: new URL(String(url)), init };
        return Response.json({
          data: [{ change_log: "public_card", column_name: "id" }],
        });
      },
    );
    await warehouse.listColumns();
    expect(seen?.url.searchParams.get("readonly")).toBe("2");
    expect(seen?.init?.body).toContain("'maindeck_docker_a.'");
  });

  it("groups columns by change log", async () => {
    const warehouse = rows(
      { change_log: "public_card", column_name: "id" },
      { change_log: "public_card", column_name: "name" },
      { change_log: "public_deck", column_name: "id" },
    );
    expect(await warehouse.listColumns()).toEqual(
      new Map([
        ["public_card", new Set(["id", "name"])],
        ["public_deck", new Set(["id"])],
      ]),
    );
  });

  it("separates an empty change log from a fence", async () => {
    expect(await rows().newestFence()).toBeNull();
    expect(await rows().newestTransactionId("public_card")).toBeNull();
    expect(
      await rows({ id: "9007199254740993", created_ms: 0 }).newestFence(),
    ).toEqual({ id: "9007199254740993", createdAt: new Date(0) });
  });
});

describe("createDuckDbWarehouse", () => {
  const local = {
    lake: "local",
    lakeDatabase: "raw",
    s3KeyId: "key",
    s3Secret: "it's",
  } as const;

  function recording(...outputs: unknown[]) {
    const requests: DuckDbRequest[] = [];
    return {
      requests,
      run: async (request: DuckDbRequest) => {
        requests.push(request);
        return JSON.stringify(outputs.shift());
      },
    };
  }

  it("describes each table, because DuckDB lists only placeholders for unloaded ones", async () => {
    const { requests, run } = recording(
      [{ change_log: "public_card" }, { change_log: "public_deck" }],
      [{ change_log: "public_card", column_name: "id" }],
    );
    const warehouse = createDuckDbWarehouse(local, "ns", run);
    expect(await warehouse.listColumns()).toEqual(
      new Map([["public_card", new Set(["id"])]]),
    );
    expect(requests[1]?.sql).toContain(
      '(DESCRIBE "raw"."ns"."public_card") UNION ALL ',
    );
    const empty = recording([]);
    expect(
      await createDuckDbWarehouse(local, "ns", empty.run).listColumns(),
    ).toEqual(new Map());
  });

  it("attaches every direct catalog read-only and escapes its secret", async () => {
    const basin = {
      lake: "basin",
      lakeDatabase: "raw",
      catalogUri: "https://catalog.cloudflarestorage.com/a/b",
      warehouse: "a_b",
      token: "it's",
    } as const;
    for (const settings of [local, basin]) {
      const { requests, run } = recording([]);
      await createDuckDbWarehouse(settings, "ns", run).newestFence();
      const setup = requests[0]?.setup ?? [];
      expect(requests[0]?.database).toBe(":memory:");
      expect(setup.at(-1)).toMatch(/^ATTACH .*READ_ONLY/);
      expect(setup.at(-2)).toContain("'it''s'");
    }
  });

  it("reads MotherDuck through its own connection, without attaching a catalog", async () => {
    const { requests, run } = recording([]);
    await createDuckDbWarehouse(
      { lake: "motherduck", lakeDatabase: "raw", token: "md-secret" },
      "ns",
      run,
    ).newestTransactionId("public_card");
    expect(requests).toMatchObject([
      { database: "md:", config: { motherduck_token: "md-secret" }, setup: [] },
    ]);
    expect(requests[0]?.sql).toContain('"raw"."ns"."public_card"');
  });
});
