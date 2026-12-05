import { expect, test } from "bun:test";
import config from "../../next.config.ts";

test("Next sets nosniff, no framing and a limited referrer on the pages it serves", async () => {
  const rules = (await config.headers?.()) ?? [];
  expect(rules.map((rule) => rule.source)).toEqual(["/:path*"]);
  const headers = Object.fromEntries(
    (rules[0]?.headers ?? []).map(({ key, value }) => [key, value]),
  );
  expect(headers).toEqual({
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "strict-origin-when-cross-origin",
  });
});

// Next does not apply `headers()` to responses it proxies through `rewrites()` (/api, /storage), so the
// front door sets them again for everything. This only checks the config text; it does not run Caddy.
test("the Caddyfile sets the same headers on every response", async () => {
  const caddyfile = await Bun.file(new URL("../../../../infra/Caddyfile", import.meta.url)).text();
  for (const header of [
    "X-Content-Type-Options nosniff",
    "X-Frame-Options DENY",
    "Referrer-Policy strict-origin-when-cross-origin",
  ]) {
    expect(caddyfile).toContain(header);
  }
});
