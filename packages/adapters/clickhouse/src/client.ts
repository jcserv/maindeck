import { z } from "zod";

export interface ClickHouseConnection {
  url: string;
  user: string;
  password: string;
}

interface ClickHouseClientOptions {
  settings?: Record<string, string>;
  timeoutMs: number;
  fetchImpl?: typeof fetch;
}

interface ClickHouseClient {
  query<T>(rows: z.ZodType<T>, sql: string): Promise<T>;
}

export function createClickHouseClient(
  connection: ClickHouseConnection,
  { settings = {}, timeoutMs, fetchImpl = fetch }: ClickHouseClientOptions,
): ClickHouseClient {
  const url = new URL(connection.url);
  url.searchParams.set("default_format", "JSON");
  for (const [name, value] of Object.entries(settings)) {
    url.searchParams.set(name, value);
  }

  return {
    async query(rows, sql) {
      const response = await fetchImpl(url, {
        method: "POST",
        headers: {
          "X-ClickHouse-User": connection.user,
          "X-ClickHouse-Key": connection.password,
        },
        body: sql,
        signal: AbortSignal.timeout(timeoutMs),
      });
      const body = await response.text();
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}: ${body.trim().slice(0, 300)}`);
      }
      return z.object({ data: rows }).parse(JSON.parse(body)).data;
    },
  };
}
