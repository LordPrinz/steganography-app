import type { ImageDetail, Operation } from "@stego/contracts";

export interface SentRequest {
  method: string;
  path: string;
  body: unknown;
}

type Reply = Response | Promise<Response>;
/** `call` counts the requests to this route, from 1. */
type Handler = (request: SentRequest, call: number) => Reply;

export const json = (body: unknown, status = 200): Response => Response.json(body, { status });

export const apiError = (
  status: number,
  code: string,
  options: { retryAfter?: number; details?: unknown; message?: string } = {},
): Response =>
  Response.json(
    { error: { code, message: options.message ?? code, details: options.details } },
    {
      status,
      headers: options.retryAfter ? { "Retry-After": String(options.retryAfter) } : undefined,
    },
  );

/**
 * Replaces `fetch` until the end of the test (`installDom` restores it). Routes are keyed "METHOD /path";
 * a request to any other route answers 501, so a test never passes by reaching an endpoint it did not name.
 */
export function fakeApi(routes: Record<string, Handler>) {
  const requests: SentRequest[] = [];
  const calls = new Map<string, number>();

  globalThis.fetch = (async (input: string, init: RequestInit = {}) => {
    const method = init.method ?? "GET";
    const body = typeof init.body === "string" ? JSON.parse(init.body) : init.body;
    const request = { method, path: input, body };
    requests.push(request);
    const route = `${method} ${input}`;
    const call = (calls.get(route) ?? 0) + 1;
    calls.set(route, call);
    return routes[route]?.(request, call) ?? apiError(501, "not_faked", { message: route });
  }) as unknown as typeof fetch;

  return {
    requests,
    sent: (route: string) => requests.filter((r) => `${r.method} ${r.path}` === route),
  };
}

export const USER = {
  id: "11111111-1111-4111-8111-111111111111",
  email: "ann@example.com",
  createdAt: "2026-01-01T00:00:00.000Z",
};
export const IMAGE_ID = "22222222-2222-4222-8222-222222222222";
export const OPERATION_ID = "33333333-3333-4333-8333-333333333333";
/** Well-formed credentials that open nothing. */
export const STEGO_KEY = `sk_${"A".repeat(43)}`;
export const RECIPE = `rp_${"A".repeat(87)}`;

export const image = (over: Partial<ImageDetail> = {}): ImageDetail => ({
  id: IMAGE_ID,
  kind: "original",
  format: "png",
  width: 64,
  height: 64,
  sizeBytes: 2048,
  sha256: "a".repeat(64),
  createdAt: "2026-01-01T00:00:00.000Z",
  url: "http://localhost:9000/stego/image.png",
  urlExpiresAt: "2026-01-01T01:00:00.000Z",
  ...over,
});

export const operation = (over: Partial<Operation> = {}): Operation => ({
  id: OPERATION_ID,
  type: "decode",
  status: "queued",
  method: "auto",
  sourceImageId: IMAGE_ID,
  resultImage: null,
  params: {},
  result: null,
  error: null,
  failedLayer: null,
  revealed: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  ...over,
});

/** The session routes of a signed-in user, or of a visitor. */
export const sessionRoutes = (user: typeof USER | null): Record<string, Handler> => ({
  "GET /api/v1/auth/me": () => (user ? json({ user }) : apiError(401, "unauthorized")),
  "POST /api/v1/auth/refresh": () => apiError(401, "unauthorized"),
});
