import { expect, test } from "bun:test";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { replaceSession, SESSION_KEY } from "./use-session.ts";

test("replaceSession drops data cached for the previous user", () => {
  const queryClient = new QueryClient();
  queryClient.setQueryData(["/api/v1/images"], [{ id: "a" }]);
  const user = { id: "u", email: "b@example.com", createdAt: "2026-01-01T00:00:00.000Z" };

  replaceSession(queryClient, user);

  expect(queryClient.getQueryData(["/api/v1/images"])).toBeUndefined();
  expect(queryClient.getQueryData(SESSION_KEY)).toEqual(user);
});

test("replaceSession drops mutations of the previous user", async () => {
  const queryClient = new QueryClient();
  await queryClient
    .getMutationCache()
    .build(queryClient, { mutationFn: async () => "old" })
    .execute(undefined);
  expect(queryClient.getMutationCache().getAll()).toHaveLength(1);

  replaceSession(queryClient, null);

  expect(queryClient.getMutationCache().getAll()).toHaveLength(0);
});

test("replaceSession(null) signs out and clears the cache", () => {
  const queryClient = new QueryClient();
  queryClient.setQueryData(["x"], 1);
  replaceSession(queryClient, null);
  expect(queryClient.getQueryData(["x"])).toBeUndefined();
  expect(queryClient.getQueryData(SESSION_KEY)).toBeNull();
});

test("replaceSession reaches components that already observe the session", () => {
  const queryClient = new QueryClient();
  queryClient.setQueryData(SESSION_KEY, null);
  const observer = new QueryObserver(queryClient, { queryKey: SESSION_KEY, staleTime: Infinity });
  const unsubscribe = observer.subscribe(() => undefined);
  const user = { id: "u", email: "b@example.com", createdAt: "2026-01-01T00:00:00.000Z" };

  replaceSession(queryClient, user);

  expect(observer.getCurrentResult().data).toEqual(user);
  unsubscribe();
});
