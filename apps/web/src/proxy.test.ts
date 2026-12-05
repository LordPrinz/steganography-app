import { expect, test } from "bun:test";
import { NextRequest } from "next/server";
import { config, proxy } from "./proxy.ts";

const source = config.matcher[0]?.source ?? "";
const matches = (path: string) => new RegExp(`^${source}$`).test(path);

test("pages are covered, the proxied /api and /storage and static files are not", () => {
  for (const path of ["/", "/sign-in", "/encode", "/apiary", "/storage-settings", "/api-docs"]) {
    expect(matches(path)).toBe(true);
  }
  for (const path of [
    "/api",
    "/api/v1/health",
    "/api/x",
    "/storage",
    "/storage/x",
    "/_next/static/chunk.js",
    "/_next/image",
    "/favicon.ico",
  ]) {
    expect(matches(path)).toBe(false);
  }
});

test("the nonce of the request header is the one in the response policy", () => {
  const response = proxy(new NextRequest("http://localhost:3000/"));
  const csp = response.headers.get("Content-Security-Policy") ?? "";
  const nonce = /'nonce-([^']+)'/.exec(csp)?.[1];
  expect(nonce).toMatch(/^[A-Za-z0-9+/=]+$/);
  // Next forwards the overridden request headers to the render under this prefix.
  expect(response.headers.get("x-middleware-request-x-nonce")).toBe(nonce ?? null);
  expect(response.headers.get("x-middleware-request-content-security-policy")).toBe(csp);
  expect(csp.match(/'nonce-/g)?.length).toBe(2);
});
