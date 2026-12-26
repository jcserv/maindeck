import { describe, expect, it } from "vitest";
import { z } from "zod";
import { monitoringShape, toMonitoringConfig } from "#cdc/monitoring-config";

const local = { CDC_CATALOG: "local" as const };
const basin = {
  CDC_CATALOG: "basin" as const,
  CDC_CATALOG_URI: "https://catalog.cloudflarestorage.com/account/lake",
  CDC_CATALOG_WAREHOUSE: "account_lake",
  CDC_CATALOG_READ_TOKEN: "read-secret",
};

function configure(
  catalog: typeof local | typeof basin,
  env: Record<string, string> = {},
) {
  return toMonitoringConfig({
    ...z.object(monitoringShape).parse(env),
    ...catalog,
  });
}

describe("toMonitoringConfig", () => {
  it("names the variable that leaves a warehouse unchecked", () => {
    expect(configure(local)).toEqual({
      clickhouse: {
        configured: false,
        reason: "CDC_CLICKHOUSE_PASSWORD is not set",
      },
      duckdb: {
        configured: false,
        reason: "CDC_LOCAL_S3_SECRET is not set",
      },
      r2: null,
    });
    const { CDC_CATALOG_READ_TOKEN: _, ...withoutToken } = basin;
    expect(
      toMonitoringConfig({
        ...z.object(monitoringShape).parse({}),
        ...withoutToken,
      }).duckdb,
    ).toMatchObject({
      configured: false,
      reason: expect.stringContaining("CDC_CATALOG_READ_TOKEN"),
    });
  });

  it("uses MotherDuck only when both of its variables are set, never DuckDB instead", () => {
    const token = { MOTHERDUCK_TOKEN: "md", CDC_LOCAL_S3_SECRET: "s3" };
    expect(configure(local, token).duckdb).toMatchObject({
      configured: false,
      reason: expect.stringContaining("MOTHERDUCK_DATABASE"),
    });
    expect(
      configure(local, { ...token, MOTHERDUCK_DATABASE: "cdc" }).duckdb,
    ).toMatchObject({ configured: true, settings: { lake: "motherduck" } });
  });

  it("reads the lake of the selected catalog", () => {
    expect(
      configure(local, { CDC_LOCAL_S3_SECRET: "s3" }).duckdb,
    ).toMatchObject({ configured: true, settings: { lake: "local" } });
    expect(configure(basin).duckdb).toMatchObject({
      configured: true,
      settings: { lake: "basin" },
    });
  });

  it("reaches ClickHouse over TLS when asked", () => {
    const url = (env: Record<string, string>) => {
      const { clickhouse } = configure(local, {
        CDC_CLICKHOUSE_PASSWORD: "secret",
        ...env,
      });
      return clickhouse.configured && clickhouse.settings.url;
    };
    expect(url({})).toBe("http://localhost:8123/");
    expect(
      url({
        CDC_CLICKHOUSE_SECURE: "true",
        CDC_CLICKHOUSE_HOST: "ch.example",
        CDC_CLICKHOUSE_PORT: "8443",
      }),
    ).toBe("https://ch.example:8443/");
  });

  it("takes the account and bucket from the catalog address", () => {
    const token = { CDC_CLOUDFLARE_ANALYTICS_TOKEN: "analytics" };
    expect(configure(basin, token).r2).toEqual({
      configured: true,
      settings: {
        accountId: "account",
        bucket: "lake",
        token: "analytics",
        maxStorageBytes: 8_000_000_000,
        maxClassAOperations: 700_000,
      },
    });
    expect(configure(basin).r2).toMatchObject({
      configured: false,
      reason: expect.stringContaining("CDC_CLOUDFLARE_ANALYTICS_TOKEN"),
    });
    for (const CDC_CATALOG_URI of ["https://example.com/account/lake", undefined]) {
      expect(
        toMonitoringConfig({
          ...z.object(monitoringShape).parse(token),
          ...basin,
          CDC_CATALOG_URI,
        }).r2,
      ).toMatchObject({
        configured: false,
        reason: expect.stringContaining("CDC_CATALOG_URI"),
      });
    }
  });
});
