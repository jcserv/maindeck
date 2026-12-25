import type { TestCase } from "./harness/harness";

export default {
  spec: "8",
  proves: "gated cycles let Neon suspend",
  skip: "needs a Neon project",
} satisfies TestCase;
