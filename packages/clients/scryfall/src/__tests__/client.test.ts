import { gzipSync } from "node:zlib";
import { afterEach, describe, expect, it, vi } from "vitest";
import { downloadBulkData, searchPrints } from "../client";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("downloadBulkData", () => {
  async function download(jsonl: string): Promise<unknown[]> {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(gzipSync(jsonl), { status: 200 }),
    );
    const rows: unknown[] = [];
    for await (const row of await downloadBulkData(
      "https://d.example/file.jsonl.gz",
    )) {
      rows.push(row);
    }
    return rows;
  }

  it("yields the last row when the file has no trailing newline", async () => {
    expect(await download('{"id":"a"}\n{"id":"b"}')).toEqual([
      { id: "a" },
      { id: "b" },
    ]);
  });

  it("skips blank lines between rows", async () => {
    expect(await download('{"id":"a"}\n\n  \n{"id":"b"}\n')).toEqual([
      { id: "a" },
      { id: "b" },
    ]);
  });
});

describe("searchPrints", () => {
  it("drops rows that are not valid cards and keeps the rest", async () => {
    const valid = {
      id: "scry-1",
      lang: "en",
      layout: "normal",
      games: ["paper"],
      name: "Test Card",
      set: "tst",
      set_name: "Test Set",
      collector_number: "1",
    };
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      Response.json({ data: [{ id: "broken" }, valid], has_more: false }),
    );

    const prints = await searchPrints("set:tst");

    expect(prints.map((print) => print.id)).toEqual(["scry-1"]);
  });
});
