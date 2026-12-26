import { resolve } from "node:path";

export const setupFile = resolve(import.meta.dirname, "setup.ts");

export const serverOnlyAlias = {
  "server-only": resolve(import.meta.dirname, "stubs/server-only.ts"),
};
