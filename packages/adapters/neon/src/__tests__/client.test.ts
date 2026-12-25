import { describe, expect, it } from "vitest";
import { readEndpointLastActiveAt } from "../client.ts";

const settings = {
  apiKey: "api-secret",
  projectId: "project-1",
  endpointId: "ep-1",
};

function readFrom(respond: () => Response | Promise<Response>) {
  return readEndpointLastActiveAt(settings, async () => respond());
}

describe("readEndpointLastActiveAt", () => {
  it("reads last_active from the endpoint resource with a bounded GET", async () => {
    let seen: { url: string; init: RequestInit | undefined } | undefined;
    const lastActiveAt = await readEndpointLastActiveAt(settings, async (url, init) => {
      seen = { url: String(url), init };
      return Response.json({
        endpoint: {
          current_state: "idle",
          last_active: "2026-12-24T12:00:00Z",
        },
      });
    });

    expect(lastActiveAt).toEqual(new Date("2026-12-24T12:00:00Z"));
    expect(seen?.url).toBe(
      "https://console.neon.tech/api/v2/projects/project-1/endpoints/ep-1",
    );
    expect(seen?.init?.method ?? "GET").toBe("GET");
    expect(seen?.init?.signal).toBeInstanceOf(AbortSignal);
  });

  it("fails on an error status without leaking the key", async () => {
    const unauthorized = () => new Response("no", { status: 401 });
    await expect(readFrom(unauthorized)).rejects.toThrow(/HTTP 401/);
    await expect(readFrom(unauthorized)).rejects.not.toThrow(/api-secret/);
  });

  it("fails when last_active is absent, since that cannot be read as idle", async () => {
    await expect(
      readFrom(() => Response.json({ endpoint: { current_state: "active" } })),
    ).rejects.toThrow(/last_active/);
  });
});
