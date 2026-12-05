import { expect, test } from "bun:test";
import { buildCsp, createNonce } from "./csp.ts";

const directive = (csp: string, name: string) =>
  csp
    .split("; ")
    .find((part) => part.startsWith(`${name} `))
    ?.split(" ")
    .slice(1) ?? [];

test("scripts and styles are allowed by nonce only, never inline", () => {
  const csp = buildCsp("abc123", { dev: false });
  expect(directive(csp, "script-src")).toEqual(["'self'", "'nonce-abc123'", "'strict-dynamic'"]);
  expect(directive(csp, "style-src")).toEqual(["'self'", "'nonce-abc123'"]);
  expect(csp).not.toContain("unsafe-inline");
  expect(csp).not.toContain("unsafe-eval");
});

test("only development may eval", () => {
  expect(directive(buildCsp("n", { dev: true }), "script-src")).toContain("'unsafe-eval'");
});

test("development lets its overlay inject styles", () => {
  expect(directive(buildCsp("n", { dev: true }), "style-src")).toEqual([
    "'self'",
    "'unsafe-inline'",
  ]);
});

test("everything else stays closed", () => {
  const csp = buildCsp("n", { dev: false });
  expect(directive(csp, "default-src")).toEqual(["'self'"]);
  expect(directive(csp, "img-src")).toEqual(["'self'", "blob:", "data:"]);
  expect(directive(csp, "connect-src")).toEqual(["'self'"]);
  expect(directive(csp, "object-src")).toEqual(["'none'"]);
  expect(directive(csp, "frame-ancestors")).toEqual(["'none'"]);
});

test("a nonce is base64 and differs per call", () => {
  const [a, b] = [createNonce(), createNonce()];
  expect(a).toMatch(/^[A-Za-z0-9+/=]+$/);
  expect(a).not.toBe(b);
});
