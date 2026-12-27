import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  assertTestDatabase,
  resolveTestDatabaseUrl,
  testDatabaseNameForCheckout,
} from "../test-database";

function clientConnectedTo(name: string) {
  return {
    $queryRaw: <T>() => Promise.resolve([{ name }] as T),
  };
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("testDatabaseNameForCheckout", () => {
  it("gives each checkout path its own stable name", () => {
    const first = mkdtempSync(join(tmpdir(), "maindeck-checkout-"));
    const second = mkdtempSync(join(tmpdir(), "maindeck-checkout-"));
    try {
      expect(testDatabaseNameForCheckout(first)).toMatch(
        /^maindeck_test_[0-9a-f]{8}$/,
      );
      expect(testDatabaseNameForCheckout(first)).toBe(
        testDatabaseNameForCheckout(first),
      );
      expect(testDatabaseNameForCheckout(first)).not.toBe(
        testDatabaseNameForCheckout(second),
      );
    } finally {
      rmSync(first, { recursive: true });
      rmSync(second, { recursive: true });
    }
  });
});

describe("resolveTestDatabaseUrl", () => {
  it("defaults to the database of this checkout", () => {
    vi.stubEnv("TEST_DATABASE_URL", undefined);

    expect(new URL(resolveTestDatabaseUrl()).pathname).toMatch(
      /^\/maindeck_test_[0-9a-f]{8}$/,
    );
  });

  it.each(["maindeck_test", "maindeck_test_0a1b2c3d"])(
    "accepts an override naming %s",
    (name) => {
      const url = `postgresql://u:p@localhost:5432/${name}`;
      vi.stubEnv("TEST_DATABASE_URL", url);

      expect(resolveTestDatabaseUrl()).toBe(url);
    },
  );

  it.each([
    "maindeck_dev",
    "maindeck",
    "maindeck_testing",
    "maindeck_test_",
    "maindeck_test_a-b",
    "maindeck_test_A1",
    "prod_maindeck_test",
    "maindeck_test_1/maindeck_dev",
  ])("refuses an override naming %s", (name) => {
    vi.stubEnv("TEST_DATABASE_URL", `postgresql://u:p@localhost:5432/${name}`);

    expect(() => resolveTestDatabaseUrl()).toThrow(/only run against/);
  });
});

describe("assertTestDatabase", () => {
  it("passes when connected to the configured test database", async () => {
    vi.stubEnv(
      "DATABASE_URL",
      "postgresql://u:p@localhost:5432/maindeck_test_0a1b2c3d",
    );

    await expect(
      assertTestDatabase(clientConnectedTo("maindeck_test_0a1b2c3d")),
    ).resolves.toBeUndefined();
  });

  it("refuses the test database of another checkout", async () => {
    vi.stubEnv(
      "DATABASE_URL",
      "postgresql://u:p@localhost:5432/maindeck_test_0a1b2c3d",
    );

    await expect(
      assertTestDatabase(clientConnectedTo("maindeck_test_ffffffff")),
    ).rejects.toThrow(/connected to maindeck_test_ffffffff/);
  });

  it("refuses a database that is not a test database even when configured", async () => {
    vi.stubEnv("DATABASE_URL", "postgresql://u:p@localhost:5432/maindeck_dev");

    await expect(
      assertTestDatabase(clientConnectedTo("maindeck_dev")),
    ).rejects.toThrow(/connected to maindeck_dev/);
  });

  it("refuses when no database is configured", async () => {
    vi.stubEnv("DATABASE_URL", undefined);

    await expect(
      assertTestDatabase(clientConnectedTo("maindeck_test_0a1b2c3d")),
    ).rejects.toThrow(/only run against/);
  });
});
