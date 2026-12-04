import { describe, expect, test } from "bun:test";
import { keyFormatError, MALFORMED_KEY_MESSAGE, parseKeyInput } from "./stego-key.ts";

// 32 zero bytes: `sk_` plus 43 base64url characters, the last one canonical.
const KEY = `sk_${"A".repeat(43)}`;

describe("parseKeyInput", () => {
  test("accepts a well-formed key", () => {
    expect(parseKeyInput(KEY)).toEqual({ status: "valid", key: KEY });
  });

  test("drops whitespace around a pasted key", () => {
    expect(parseKeyInput(`  ${KEY}\n`)).toEqual({ status: "valid", key: KEY });
  });

  test("treats blank input as no key", () => {
    expect(parseKeyInput("")).toEqual({ status: "empty" });
    expect(parseKeyInput("  \t ")).toEqual({ status: "empty" });
  });

  test.each([
    ["wrong prefix", `pk_${"A".repeat(43)}`],
    ["too short", `sk_${"A".repeat(42)}`],
    ["too long", `${KEY}A`],
    ["outside base64url", `sk_${"A".repeat(42)}+`],
    ["non-canonical last character", `sk_${"A".repeat(42)}B`],
    ["space inside", `sk_${"A".repeat(20)} ${"A".repeat(22)}A`],
  ])("rejects a key with %s", (_name, value) => {
    expect(parseKeyInput(value)).toEqual({ status: "malformed" });
  });
});

describe("keyFormatError", () => {
  test("is null for empty and valid input", () => {
    expect(keyFormatError("")).toBeNull();
    expect(keyFormatError(KEY)).toBeNull();
  });

  test("explains what a key looks like", () => {
    expect(keyFormatError("hunter2")).toBe(MALFORMED_KEY_MESSAGE);
    expect(MALFORMED_KEY_MESSAGE).toContain("sk_");
    expect(MALFORMED_KEY_MESSAGE).toContain("46");
  });
});
