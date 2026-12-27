import { otlpHeaders } from "./env";

const FORWARDED_HEADERS = ["content-type", "content-encoding"];

interface OtlpForwardRequest {
  endpoint: string;
  signal: string;
  headers: Headers;
  body: ArrayBuffer;
  timeoutMs: number;
}

interface OtlpForwardResult {
  status: number;
  retryAfter: string | null;
}

export async function forwardOtlp(
  request: OtlpForwardRequest,
): Promise<OtlpForwardResult> {
  const headers = new Headers(otlpHeaders());
  for (const name of FORWARDED_HEADERS) {
    const value = request.headers.get(name);
    if (value) headers.set(name, value);
  }
  const upstream = await fetch(
    `${request.endpoint.replace(/\/+$/, "")}/v1/${request.signal}`,
    {
      method: "POST",
      headers,
      body: request.body,
      signal: AbortSignal.timeout(request.timeoutMs),
    },
  );
  await upstream.body?.cancel();
  return {
    status: upstream.status,
    retryAfter: upstream.headers.get("retry-after"),
  };
}
