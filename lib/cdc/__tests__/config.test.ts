import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { loadConfig, toContainerEnv } from "#cdc/config";

const docker = {
  CDC_SOURCE: "docker",
  CDC_SOURCE_HOST: "postgres",
  CDC_SOURCE_PORT: "5432",
  CDC_SOURCE_DB: "maindeck_dev",
  CDC_SOURCE_USER: "debezium",
  CDC_SOURCE_PASSWORD: "source-secret",
  CDC_SOURCE_SSLMODE: "disable",
};

const neon = {
  ...docker,
  CDC_SOURCE: "neon",
  CDC_SOURCE_HOST: "ep-test-123.us-east-2.aws.neon.tech",
  CDC_SOURCE_SSLMODE: "require",
  CDC_NEON_API_KEY: "api-secret",
  CDC_NEON_PROJECT_ID: "project-1",
  CDC_NEON_ENDPOINT_ID: "ep-test-123",
  CDC_CATALOG: "basin",
  CDC_CATALOG_URI: "https://catalog.cloudflarestorage.com/account/bucket",
  CDC_CATALOG_WAREHOUSE: "account_bucket",
  CDC_CATALOG_TOKEN: "write-secret",
  CDC_CATALOG_READ_TOKEN: "read-secret",
};

describe("loadConfig", () => {
  it("defaults the mode by source and lets CDC_MODE override it", () => {
    expect(loadConfig(docker).mode).toBe("daemon");
    expect(loadConfig(neon).mode).toBe("drain");
    expect(loadConfig({ ...docker, CDC_MODE: "drain" }).mode).toBe("drain");
  });

  it("shares no slot, publication, offset file, or namespace between sources", () => {
    const a = toContainerEnv(loadConfig(docker));
    const b = toContainerEnv(loadConfig(neon));
    for (const key of [
      "CDC_SLOT_NAME",
      "CDC_PUBLICATION_NAME",
      "CDC_OFFSET_FILE",
      "CDC_ICEBERG_NAMESPACE",
    ] as const) {
      expect(a[key]).not.toBe(b[key]);
    }
    expect(b.CDC_SLOT_NAME).toBe("maindeck_cdc_neon");
  });

  it("reports every missing variable at once without echoing secrets", () => {
    const { CDC_SOURCE_HOST: _host, CDC_NEON_API_KEY: _key, ...rest } = neon;
    const load = () => loadConfig({ ...rest, CDC_SOURCE_DB: "" });
    expect(load).toThrow(/CDC_SOURCE_HOST/);
    expect(load).toThrow(/CDC_SOURCE_DB/);
    expect(load).toThrow(/CDC_NEON_API_KEY/);
    expect(load).not.toThrow(/source-secret/);
  });

  it.each([
    ["CDC_SOURCE", "rds"],
    ["CDC_MODE", "stream"],
    ["CDC_SOURCE_PORT", "0"],
    ["CDC_SOURCE_PORT", "54x"],
    ["CDC_SOURCE_SSLMODE", "prefer"],
    ["CDC_NEON_ACTIVITY_MARGIN_SECONDS", "-1"],
    ["CDC_CATALOG", "r2"],
    ["CDC_WRAPPER_HOST", "localhost"],
    ["CDC_WRAPPER_PORT", "5433"],
  ])("rejects %s=%s", (name, value) => {
    expect(() => loadConfig({ ...neon, [name]: value })).toThrow(name);
  });

  it("rejects a pooled Neon host, which cannot carry logical replication", () => {
    expect(() =>
      loadConfig({
        ...neon,
        CDC_SOURCE_HOST: "ep-test-123-pooler.us-east-2.aws.neon.tech",
      }),
    ).toThrow(/CDC_SOURCE_HOST.*direct/);
  });

  it("requires the admin user and password together", () => {
    expect(() => loadConfig({ ...docker, CDC_ADMIN_USER: "owner" })).toThrow(
      /CDC_ADMIN_PASSWORD/,
    );
    expect(
      loadConfig({
        ...docker,
        CDC_ADMIN_USER: "owner",
        CDC_ADMIN_PASSWORD: "pw",
      }).admin,
    ).toEqual({ user: "owner", password: "pw" });
  });

  it("connects the wrapper to the host-side address while the container keeps its own", () => {
    const config = loadConfig({
      ...docker,
      CDC_WRAPPER_HOST: "localhost",
      CDC_WRAPPER_PORT: "5433",
    });
    expect(config.wrapperAddress).toEqual({ host: "localhost", port: 5433 });
    expect(toContainerEnv(config)).toMatchObject({
      CDC_SOURCE_HOST: "postgres",
      CDC_SOURCE_PORT: "5432",
    });
    expect(loadConfig(neon).wrapperAddress).toEqual({
      host: neon.CDC_SOURCE_HOST,
      port: 5432,
    });
  });
});

describe("catalog", () => {
  it.each(["local", undefined])(
    "keeps Neon data out of the local catalog unless a rehearsal allows it: %s",
    (catalog) => {
      const env = { ...neon, CDC_CATALOG: catalog };
      expect(() => loadConfig(env)).toThrow(
        /CDC_CATALOG.*basin.*CDC_ALLOW_NEON_LOCAL_CATALOG/,
      );
      const config = loadConfig({
        ...env,
        CDC_ALLOW_NEON_LOCAL_CATALOG: "true",
      });
      expect(toContainerEnv(config).CDC_CATALOG).toBe("local");
    },
  );
});

describe("basin catalog", () => {
  it("names every missing value, on any source, without echoing secrets", () => {
    const load = () =>
      loadConfig({
        ...docker,
        CDC_CATALOG: "basin",
        CDC_CATALOG_TOKEN: "write-secret",
        CDC_CATALOG_READ_TOKEN: "",
      });
    expect(load).toThrow(/CDC_CATALOG_URI is required/);
    expect(load).toThrow(/CDC_CATALOG_WAREHOUSE is required/);
    expect(load).toThrow(/CDC_CATALOG_READ_TOKEN is required/);
    expect(load).not.toThrow(/write-secret|CDC_CATALOG_TOKEN/);
  });

  it.each([
    ["CDC_CATALOG_URI", "http://catalog:8181"],
    ["CDC_CATALOG_WAREHOUSE", "s3://warehouse/"],
  ])("rejects the local default left in %s", (name, value) => {
    expect(() => loadConfig({ ...neon, [name]: value })).toThrow(name);
    expect(() => loadConfig({ ...docker, [name]: value })).not.toThrow();
  });
});

describe("CDC_INSTANCE", () => {
  const names = (env: Record<string, string>) => {
    const config = loadConfig({ ...env, CDC_STATE_DIR: "/state" });
    const container = toContainerEnv(config);
    return [
      container.CDC_SLOT_NAME,
      container.CDC_PUBLICATION_NAME,
      container.CDC_OFFSET_FILE,
      container.CDC_ICEBERG_NAMESPACE,
      config.stateFile,
    ];
  };

  it("leaves every name unchanged when unset", () => {
    expect(names(docker)).toEqual([
      "maindeck_cdc_docker",
      "maindeck_cdc_docker",
      "offsets-docker.dat",
      "maindeck_docker",
      "/state/state-docker.json",
    ]);
  });

  it("separates every name of a rehearsal from production", () => {
    expect(names({ ...neon, CDC_INSTANCE: "rehearsal_1" })).toEqual([
      "maindeck_cdc_neon_rehearsal_1",
      "maindeck_cdc_neon_rehearsal_1",
      "offsets-neon_rehearsal_1.dat",
      "maindeck_neon_rehearsal_1",
      "/state/state-neon_rehearsal_1.json",
    ]);
  });

  it.each(["Prod", "a-b", "../x", "a".repeat(33)])("rejects %s", (value) => {
    expect(() => loadConfig({ ...docker, CDC_INSTANCE: value })).toThrow(
      /CDC_INSTANCE/,
    );
  });
});

describe("state directory", () => {
  it("expands a leading ~/, which dotenv files pass through literally", () => {
    const stateDir = (value?: string) =>
      loadConfig({ ...docker, CDC_STATE_DIR: value }).stateDir;
    expect(stateDir("~/cdc")).toBe(path.join(os.homedir(), "cdc"));
    expect(stateDir("/var/~/cdc")).toBe("/var/~/cdc");
    expect(stateDir()).toBe(
      path.join(os.homedir(), ".local/state/maindeck-cdc"),
    );
  });
});

describe("toContainerEnv", () => {
  it("shortens the batch wait only in drain mode", () => {
    expect(toContainerEnv(loadConfig(neon)).CDC_MAX_WAIT_MS).toBe("10000");
    expect(toContainerEnv(loadConfig(docker)).CDC_MAX_WAIT_MS).toBe("300000");
  });
});
