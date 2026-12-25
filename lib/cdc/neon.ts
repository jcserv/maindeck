import { z } from "zod";
import type { NeonSettings } from "#cdc/config";
import type { EndpointActivity } from "#cdc/gate";

const API_BASE = "https://console.neon.tech/api/v2";
const TIMEOUT_MS = 10_000;

const EndpointResponseSchema = z.object({
  endpoint: z.object({ last_active: z.iso.datetime({ offset: true }) }),
});

export function createNeonActivity(
  settings: NeonSettings,
  fetchImpl: typeof fetch = fetch,
): EndpointActivity {
  const url =
    `${API_BASE}/projects/${encodeURIComponent(settings.projectId)}` +
    `/endpoints/${encodeURIComponent(settings.endpointId)}`;
  return {
    marginMs: settings.activityMarginMs,
    async lastActiveAt() {
      const response = await fetchImpl(url, {
        headers: {
          Accept: "application/json",
          Authorization: `Bearer ${settings.apiKey}`,
        },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (!response.ok) {
        throw new Error(`Neon endpoint lookup failed: HTTP ${response.status}`);
      }
      const parsed = EndpointResponseSchema.safeParse(await response.json());
      if (!parsed.success) {
        throw new Error(
          `Neon endpoint response is unusable: ${z.prettifyError(parsed.error)}`,
        );
      }
      return new Date(parsed.data.endpoint.last_active);
    },
  };
}
