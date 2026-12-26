import { beforeEach, describe, expect, it, vi } from "vitest";
import { GET } from "../status/route";

const SECRET = "test-token";
const STATUS_SECRET = "status-only-token";

const { findMany } = vi.hoisted(() => ({ findMany: vi.fn() }));

// Mock getWorld().runs.list to return a minimal valid response
vi.mock("workflow/runtime", () => ({
  getWorld: vi.fn(() => ({
    runs: {
      list: vi.fn().mockResolvedValue({ data: [] }),
    },
  })),
}));

vi.mock("workflow/observability", () => ({
  parseWorkflowName: vi.fn(() => null),
}));

vi.mock("@maindeck/db", () => ({
  prisma: { ingestCheckpoint: { findMany } },
}));

vi.mock("@/workflows/scryfall/steps", () => ({
  SCRYFALL_SOURCE: "scryfall:default_cards",
}));

vi.mock("@/workflows/precon/steps", () => ({
  PRECON_SOURCE: "mtgjson:decks",
}));

beforeEach(() => {
  vi.stubEnv("CRON_SECRET", SECRET);
  vi.stubEnv("INGEST_STATUS_SECRET", STATUS_SECRET);
  findMany.mockReset().mockResolvedValue([]);
});

function req(headers: Record<string, string> = {}): Request {
  return new Request("http://localhost/api/ingest/status", {
    method: "GET",
    headers,
  });
}

describe("GET /api/ingest/status", () => {
  it("returns 401 when the authorization header is missing", async () => {
    const res = await GET(req());
    expect(res.status).toBe(401);
  });

  it("returns 401 when the bearer token is garbage", async () => {
    const res = await GET(req({ authorization: "Bearer garbage" }));
    expect(res.status).toBe(401);
  });

  it("returns 401 when the authorization header lacks the Bearer prefix", async () => {
    const res = await GET(req({ authorization: SECRET }));
    expect(res.status).toBe(401);
  });

  it("returns 401 when the token is the right length but wrong value", async () => {
    const wrongSameLength = "x".repeat(SECRET.length);
    const res = await GET(req({ authorization: `Bearer ${wrongSameLength}` }));
    expect(res.status).toBe(401);
  });

  it("returns 200 with workflows shape when the bearer token matches", async () => {
    const res = await GET(req({ authorization: `Bearer ${SECRET}` }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toHaveProperty("workflows");
    expect(body.workflows).toHaveProperty("scryfallIngestWorkflow");
    expect(body.workflows).toHaveProperty("preconIngestWorkflow");
  });

  it("accepts the status-only secret", async () => {
    const res = await GET(req({ authorization: `Bearer ${STATUS_SECRET}` }));
    expect(res.status).toBe(200);
  });

  it("reports each workflow's checkpoint, or null when none was committed", async () => {
    findMany.mockResolvedValue([
      {
        source: "scryfall:default_cards",
        updatedAt: "2026-12-25T22:06:29.602+00:00",
        ranAt: new Date("2026-12-26T01:00:00.000Z"),
      },
    ]);
    const res = await GET(req({ authorization: `Bearer ${SECRET}` }));
    const body = await res.json();
    expect(body.checkpoints).toEqual({
      scryfallIngestWorkflow: {
        version: "2026-12-25T22:06:29.602+00:00",
        committedAt: "2026-12-26T01:00:00.000Z",
      },
      preconIngestWorkflow: null,
    });
  });
});
