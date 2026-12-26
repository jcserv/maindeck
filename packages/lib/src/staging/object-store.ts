import type { BatchStorage } from "./types";

export interface ObjectStore {
  put(key: string, body: string, contentType: string): Promise<void>;
  get(key: string): Promise<string | null>;
  deleteMany(keys: readonly string[]): Promise<void>;
}

export class ObjectStoreBatchStorage<T> implements BatchStorage<T> {
  constructor(
    readonly store: ObjectStore,
    private readonly namespace: string,
  ) {}

  private keyFor(runId: string, index: number): string {
    return `${this.namespace}/${runId}/batch-${index}.json`;
  }

  async writeBatch(runId: string, index: number, items: T[]): Promise<void> {
    await this.store.put(
      this.keyFor(runId, index),
      JSON.stringify(items),
      "application/json",
    );
  }

  async readBatch(runId: string, index: number): Promise<T[]> {
    const key = this.keyFor(runId, index);
    const body = await this.store.get(key);
    if (body === null) {
      throw new Error(`ObjectStoreBatchStorage.readBatch: missing batch ${key}`);
    }
    return JSON.parse(body) as T[];
  }

  async cleanup(runId: string, totalBatches: number): Promise<void> {
    if (totalBatches <= 0) return;
    const keys = Array.from({ length: totalBatches }, (_, i) =>
      this.keyFor(runId, i),
    );
    await this.store.deleteMany(keys);
  }
}
