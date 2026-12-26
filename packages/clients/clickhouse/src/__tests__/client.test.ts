import { describe, expect, it } from "vitest";
import { z } from "zod";
import { createClickHouseClient } from "../client.ts";

const connection = {
  url: "http://localhost:8123/",
  user: "reader",
  password: "secret",
};
const Rows = z.array(z.object({ id: z.string() }));

describe("createClickHouseClient", () => {
  it("sends a time-limited query with its settings, and the password outside the URL", async () => {
    let seen: { url: URL; init: RequestInit | undefined } | undefined;
    const client = createClickHouseClient(connection, {
      settings: { readonly: "2" },
      timeoutMs: 1_000,
      fetchImpl: async (url, init) => {
        seen = { url: new URL(String(url)), init };
        return Response.json({ data: [{ id: "1" }] });
      },
    });
    expect(await client.query(Rows, "SELECT 1")).toEqual([{ id: "1" }]);
    expect(seen?.url.searchParams.get("readonly")).toBe("2");
    expect(seen?.url.href).not.toContain("secret");
    expect(seen?.init?.signal).toBeInstanceOf(AbortSignal);
  });

  it("fails on an error status and on a response of the wrong shape", async () => {
    const queryFrom = (respond: () => Response) =>
      createClickHouseClient(connection, {
        timeoutMs: 1_000,
        fetchImpl: async () => respond(),
      }).query(Rows, "SELECT 1");
    await expect(
      queryFrom(() => new Response("Code: 60. UNKNOWN_TABLE", { status: 404 })),
    ).rejects.toThrow(/HTTP 404: Code: 60/);
    await expect(
      queryFrom(() => Response.json({ data: [{ id: null }] })),
    ).rejects.toThrow();
  });
});
