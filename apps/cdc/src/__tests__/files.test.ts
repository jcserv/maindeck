import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { resolveFromInvocation } from "#cdc/files";

describe("resolveFromInvocation", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("resolves against the directory pnpm was called from, not the package it runs in", () => {
    vi.stubEnv("INIT_CWD", "/somewhere/else");
    expect(resolveFromInvocation("cdc.env")).toBe("/somewhere/else/cdc.env");
    expect(resolveFromInvocation("/etc/cdc.env")).toBe("/etc/cdc.env");
  });

  it("resolves against the working directory when pnpm did not start it", () => {
    vi.stubEnv("INIT_CWD", undefined);
    expect(resolveFromInvocation("cdc.env")).toBe(path.join(process.cwd(), "cdc.env"));
  });
});
