import { describe, expect, it, vi } from "vitest";
import { ObjectStoreBatchStorage, type ObjectStore } from "../object-store";

function makeStore(): { [K in keyof ObjectStore]: ReturnType<typeof vi.fn<ObjectStore[K]>> } {
  return {
    put: vi.fn<ObjectStore["put"]>().mockResolvedValue(undefined),
    get: vi.fn<ObjectStore["get"]>(),
    deleteMany: vi.fn<ObjectStore["deleteMany"]>().mockResolvedValue(undefined),
  };
}

describe("ObjectStoreBatchStorage", () => {
  it("writes a batch as JSON under <namespace>/<runId>/batch-<index>.json", async () => {
    const store = makeStore();
    const storage = new ObjectStoreBatchStorage<{ name: string }>(store, "scryfall");

    await storage.writeBatch("run1", 0, [{ name: "A" }]);

    expect(store.put).toHaveBeenCalledWith(
      "scryfall/run1/batch-0.json",
      JSON.stringify([{ name: "A" }]),
      "application/json",
    );
  });

  it("reads a batch back from the same key", async () => {
    const store = makeStore();
    store.get.mockResolvedValueOnce(JSON.stringify([{ name: "A" }]));
    const storage = new ObjectStoreBatchStorage<{ name: string }>(store, "scryfall");

    expect(await storage.readBatch("run1", 2)).toEqual([{ name: "A" }]);
    expect(store.get).toHaveBeenCalledWith("scryfall/run1/batch-2.json");
  });

  it("throws 'missing batch' when the object does not exist", async () => {
    const store = makeStore();
    store.get.mockResolvedValueOnce(null);
    const storage = new ObjectStoreBatchStorage(store, "scryfall");

    await expect(storage.readBatch("run1", 7)).rejects.toThrow(
      /missing batch scryfall\/run1\/batch-7\.json/,
    );
  });

  it("cleans up every batch key in one call", async () => {
    const store = makeStore();
    const storage = new ObjectStoreBatchStorage(store, "scryfall");

    await storage.cleanup("run1", 3);

    expect(store.deleteMany).toHaveBeenCalledTimes(1);
    expect(store.deleteMany).toHaveBeenCalledWith([
      "scryfall/run1/batch-0.json",
      "scryfall/run1/batch-1.json",
      "scryfall/run1/batch-2.json",
    ]);
  });

  it("skips the store when there are no batches to clean up", async () => {
    const store = makeStore();
    const storage = new ObjectStoreBatchStorage(store, "scryfall");

    await storage.cleanup("run-empty", 0);

    expect(store.deleteMany).not.toHaveBeenCalled();
  });
});
