import { expect, test } from "bun:test";
import config from "../../next.config.ts";

test("every path gets nosniff, no framing and a limited referrer", async () => {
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
