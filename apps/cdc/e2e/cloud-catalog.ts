import type { TestCase } from "./harness/harness";

export default {
  spec: "milestone 3",
  proves: "the same tests against Cloudflare Basin and MotherDuck",
  skip: "needs a Cloudflare R2 Basin catalog and a MotherDuck account",
} satisfies TestCase;
