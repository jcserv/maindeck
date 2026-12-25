import { defineProject } from "vitest/config";

export default defineProject({
  test: { name: "adapter-neon", environment: "node", include: ["src/**/*.test.ts"] },
});
