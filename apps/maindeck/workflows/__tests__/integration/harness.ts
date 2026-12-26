import { gzipSync } from "node:zlib";
import { onTestFinished, expect, vi } from "vitest";
import { getWorld } from "workflow/runtime";

type Route = () => Response | Promise<Response>;

export function stubNetwork(routes: Record<string, Route>) {
  const requests: string[] = [];
  const unexpected: string[] = [];
  vi.stubGlobal("fetch", async (input: string | URL | Request) => {
    const url = new URL(input instanceof Request ? input.url : input);
    const key = url.origin + url.pathname;
    requests.push(key);
    const route = routes[key];
    if (!route) {
      unexpected.push(key);
      throw new Error(`Unexpected outbound request to ${key}`);
    }
    return route();
  });
  onTestFinished(() => {
    expect(unexpected).toEqual([]);
  });
  return requests;
}

export const BULK_DOWNLOAD_URL = "https://data.scryfall.io/default-cards.jsonl";

function scryfallCard(index: number) {
  return {
    id: `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
    name: `Test Card ${index}`,
    lang: "en",
    layout: "normal",
    games: ["paper"],
    set: "tst",
    set_name: "Test Set",
    collector_number: String(index),
    type_line: "Creature",
    image_uris: { normal: `https://cards.scryfall.io/${index}.jpg` },
  };
}

export function scryfallRoutes(options: {
  updatedAt: string;
  cardCount: number;
  onDownload?: () => Promise<void>;
}): Record<string, Route> {
  return {
    "https://api.scryfall.com/bulk-data": () =>
      Response.json({
        data: [
          {
            type: "default_cards",
            jsonl_download_uri: BULK_DOWNLOAD_URL,
            updated_at: options.updatedAt,
          },
        ],
      }),
    [BULK_DOWNLOAD_URL]: async () => {
      await options.onDownload?.();
      const cards = Array.from({ length: options.cardCount }, (_, index) =>
        JSON.stringify(scryfallCard(index)),
      );
      return new Response(gzipSync(cards.join("\n")));
    },
    "https://api.scryfall.com/cards/search": () =>
      Response.json({ object: "error" }, { status: 404 }),
  };
}

export async function listSteps(runId: string) {
  const { data } = await getWorld().steps.list({
    runId,
    pagination: { limit: 100 },
    resolveData: "none",
  });
  return data
    .map(({ stepName, status, attempt }) => ({
      name: stepName.split("//").at(-1),
      status,
      attempt,
    }))
    .sort((a, b) => String(a.name).localeCompare(String(b.name)));
}
