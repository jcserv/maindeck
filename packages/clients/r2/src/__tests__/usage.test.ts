import { describe, expect, it } from "vitest";
import { readR2Usage } from "../usage.ts";

const settings = {
  accountId: "account",
  bucket: "lake",
  token: "api-secret",
};
const window = {
  start: new Date("2026-11-24T12:00:00Z"),
  end: new Date("2026-12-24T12:00:00Z"),
};
const operation = (actionType: string, requests: number) => ({
  sum: { requests },
  dimensions: { actionType },
});
const account = {
  operations: [
    operation("PutObject", 100),
    operation("ListObjects", 20),
    operation("GetObject", 5_000),
    operation("DeleteObject", 7_000),
  ],
  storage: [
    {
      max: { payloadSize: 1_000, metadataSize: 50 },
      dimensions: { datetime: "2026-12-24T11:00:00Z" },
    },
  ],
};
const read = (body: unknown, status = 200) =>
  readR2Usage(settings, window, async () => Response.json(body, { status }));
const reply = (...accounts: unknown[]) => ({
  data: { viewer: { accounts } },
  errors: null,
});

describe("readR2Usage", () => {
  it("adds up only Class A operations, and counts metadata as storage", async () => {
    expect(await read(reply(account))).toEqual({
      storageBytes: 1_050,
      storageSampledAt: "2026-12-24T11:00:00Z",
      classAOperations: 120,
      unclassifiedActions: [],
    });
  });

  it.each([
    "GetBucketNotificationConfiguration",
    "GetBucketSippyConfiguration",
  ])("treats %s as a known read, not as Class A", async (action) => {
    const usage = await read(
      reply({
        ...account,
        operations: [...account.operations, operation(action, 3)],
      }),
    );
    expect(usage.classAOperations).toBe(120);
    expect(usage.unclassifiedActions).toEqual([]);
  });

  it("counts an unknown operation as Class A and names it", async () => {
    const usage = await read(
      reply({
        ...account,
        operations: [...account.operations, operation("NewAction", 3)],
      }),
    );
    expect(usage.classAOperations).toBe(123);
    expect(usage.unclassifiedActions).toEqual(["NewAction"]);
  });

  it("asks for one bucket over the given window, with a time limit", async () => {
    let init: RequestInit | undefined;
    await readR2Usage(settings, window, async (_url, seen) => {
      init = seen;
      return Response.json(reply(account));
    });
    expect(JSON.parse(String(init?.body)).variables).toEqual({
      accountTag: "account",
      bucketName: "lake",
      startDate: "2026-11-24T12:00:00.000Z",
      endDate: "2026-12-24T12:00:00.000Z",
    });
    expect(init?.signal).toBeInstanceOf(AbortSignal);
  });

  it.each([
    ["an error status", {}, 403, /HTTP 403/],
    [
      "a GraphQL error sent with status 200",
      { data: null, errors: [{ message: "not authorized" }] },
      200,
      /not authorized/,
    ],
    ["an unknown shape", { data: { viewer: {} } }, 200, /unusable/],
    ["no data", { data: null }, 200, /returned no storage/],
    ["no account", reply(), 200, /returned no storage/],
    [
      "no storage sample",
      reply({ ...account, storage: [] }),
      200,
      /returned no storage/,
    ],
    [
      "no operations",
      reply({ ...account, operations: [] }),
      200,
      /no operations/,
    ],
  ])("fails instead of reporting zero on %s", async (_, body, status, error) => {
    await expect(read(body, status)).rejects.toThrow(error);
    await expect(read(body, status)).rejects.not.toThrow(/api-secret/);
  });
});
