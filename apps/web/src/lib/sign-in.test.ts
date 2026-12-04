import { afterEach, describe, expect, test } from "bun:test";
import type { LoginRequest } from "@stego/contracts";
import { MutationObserver, QueryClient } from "@tanstack/react-query";
import { SESSION_KEY } from "@/hooks/use-session.ts";
import { createKeyStore } from "./key-store.ts";
import { completeSignIn, signIn } from "./sign-in.ts";

const KEY = `sk_${"A".repeat(43)}`;
const USER = {
  id: "00000000-0000-4000-8000-000000000001",
  email: "a@example.com",
  createdAt: "2026-01-01T00:00:00.000Z",
};
const credentials = { email: "a@example.com", password: "secret-password" };
const realFetch = globalThis.fetch;

function fakeApi(verifyStatus: number) {
  globalThis.fetch = (async (input: unknown) => {
    const path = String(input);
    if (path.endsWith("/auth/login")) return Response.json({ user: USER });
    if (path.endsWith("/keys/verify")) {
      return verifyStatus === 204
        ? new Response(null, { status: 204 })
        : Response.json({ error: { code: "key_invalid", message: "no" } }, { status: 400 });
    }
    return new Response(null, { status: 404 });
  }) as unknown as typeof fetch;
}

afterEach(() => {
  globalThis.fetch = realFetch;
});

/** Everything the two caches hold, as one string. */
function cachesAsText(queryClient: QueryClient) {
  const mutations = queryClient
    .getMutationCache()
    .getAll()
    .map((m) => ({ state: m.state, options: m.options.mutationKey }));
  const queries = queryClient
    .getQueryCache()
    .getAll()
    .map((q) => q.state);
  return JSON.stringify({ mutations, queries });
}

describe("sign-in", () => {
  test("the stego key never reaches the mutation or query cache", async () => {
    fakeApi(204);
    const queryClient = new QueryClient();
    const store = createKeyStore();
    let pendingKey: string | undefined = KEY;
    const observer = new MutationObserver(queryClient, {
      mutationFn: ({ credentials }: { credentials: LoginRequest }) =>
        signIn("sign-in", credentials, pendingKey),
      gcTime: 0,
    });

    const result = await observer.mutate({ credentials });
    completeSignIn(queryClient, store.set, result, pendingKey);
    pendingKey = undefined;

    expect(store.get()).toBe(KEY);
    expect(cachesAsText(queryClient)).not.toContain("sk_");
    expect(queryClient.getQueryData(SESSION_KEY)).toEqual(USER);
  });

  test("a key that fails the check is not kept and is reported", async () => {
    fakeApi(400);
    const queryClient = new QueryClient();
    const store = createKeyStore();
    const result = await signIn("sign-in", credentials, KEY);
    const problem = completeSignIn(queryClient, store.set, result, KEY);
    expect(store.get()).toBeNull();
    expect(problem).not.toBeNull();
    expect(queryClient.getQueryData(SESSION_KEY)).toEqual(USER);
  });

  test("a login without a key drops the previous user's key", async () => {
    fakeApi(204);
    const queryClient = new QueryClient();
    const store = createKeyStore();
    store.set("sk_previous");
    const result = await signIn("sign-in", credentials, undefined);
    expect(completeSignIn(queryClient, store.set, result, undefined)).toBeNull();
    expect(store.get()).toBeNull();
  });
});
