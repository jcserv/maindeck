import { describe, expect, it } from "vitest";
import {
  createClickHouseWarehouse,
  createDuckDbWarehouse,
  type DuckDbRequest,
} from "#cdc/warehouse";

describe("createClickHouseWarehouse", () => {
  const settings = {
    url: "http://localhost:8123/",
    user: "reader",
    password: "secret",
    lakeDatabase: "iceberg",
  };
  const respondingWith = (respond: () => Response) =>
    createClickHouseWarehouse(settings, "maindeck_docker_a", async () =>
      respond(),
    );
  const rows = (...data: unknown[]) => respondingWith(() => Response.json({ data }));

  it("sends a read-only, time-limited query with the password outside the URL", async () => {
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
    expect(seen?.url.href).not.toContain("secret");
    expect(seen?.init?.signal).toBeInstanceOf(AbortSignal);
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

  it("fails on an error status and on a response of the wrong shape", async () => {
    await expect(
      respondingWith(
        () => new Response("Code: 60. UNKNOWN_TABLE", { status: 404 }),
      ).newestFence(),
    ).rejects.toThrow(/HTTP 404: Code: 60/);
    await expect(rows({ id: null }).newestFence()).rejects.toThrow();
  });
});

describe("createDuckDbWarehouse", () => {
  const local = {
    lake: "local",
    lakeDatabase: "iceberg",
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
      '(DESCRIBE "iceberg"."ns"."public_card") UNION ALL ',
    );
    const empty = recording([]);
    expect(
      await createDuckDbWarehouse(local, "ns", empty.run).listColumns(),
    ).toEqual(new Map());
  });

  it("attaches every direct catalog read-only and escapes its secret", async () => {
    const basin = {
      lake: "basin",
      lakeDatabase: "iceberg",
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

  it("connects to MotherDuck without naming a database it could create", async () => {
    const { requests, run } = recording([]);
    await createDuckDbWarehouse(
      { lake: "motherduck", lakeDatabase: "iceberg", token: "md-secret" },
      "ns",
      run,
    ).newestFence();
    expect(requests[0]).toMatchObject({
      database: "md:",
      config: { motherduck_token: "md-secret" },
      setup: [],
    });
  });

  it("removes the secret from a failure", async () => {
    const warehouse = createDuckDbWarehouse(
      { lake: "motherduck", lakeDatabase: "iceberg", token: "md-secret" },
      "ns",
      async () => {
        throw new Error("bad token md-secret");
      },
    );
    await expect(warehouse.newestFence()).rejects.toThrow("bad token ***");
  });
});
