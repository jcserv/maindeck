export interface Clock {
  now(): Date;
  sleep(ms: number, signal: AbortSignal): Promise<void>;
}

export function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export async function withCleanup<T>(
  body: () => Promise<T>,
  cleanup: () => Promise<void>,
): Promise<T> {
  let result: T;
  try {
    result = await body();
  } catch (err) {
    try {
      await cleanup();
    } catch (cleanupErr) {
      throw new AggregateError(
        [err, cleanupErr],
        `${errorMessage(err)}; cleanup also failed: ${errorMessage(cleanupErr)}`,
      );
    }
    throw err;
  }
  await cleanup();
  return result;
}
