import { describe, expect, test } from "bun:test";
import { generateKey, hashKey } from "./generate.ts";

describe("generateKey", () => {
  test("has the sk_ + base64url(32 bytes) shape and a SHA-256 hex hash", () => {
    const { raw, hash } = generateKey();
    expect(raw).toMatch(/^sk_[A-Za-z0-9_-]{43}$/);
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
  });

  test("hashKey of a generated key gives the stored hash", () => {
    const { raw, hash } = generateKey();
    expect(hashKey(raw)).toBe(hash);
  });

  test("1000 keys are all different, as are their hashes", () => {
    const keys = Array.from({ length: 1000 }, generateKey);
    expect(new Set(keys.map((k) => k.raw)).size).toBe(1000);
    expect(new Set(keys.map((k) => k.hash)).size).toBe(1000);
  });
});

describe("hashKey", () => {
  test("hashes the 32 decoded bytes", () => {
    const bytes = new Uint8Array(32).fill(7);
    const expected = new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
    expect(hashKey(`sk_${Buffer.from(bytes).toString("base64url")}`)).toBe(expected);
  });

  test.each([
    ["empty", ""],
    ["no prefix", "A".repeat(43)],
    ["wrong prefix", `pk_${"A".repeat(43)}`],
    ["too short", `sk_${"A".repeat(42)}`],
    ["too long", `sk_${"A".repeat(44)}`],
    ["padding", `sk_${"A".repeat(43)}=`],
    ["standard base64 characters", `sk_${"+".repeat(43)}`],
    ["non-canonical last character", `sk_${"A".repeat(42)}B`],
    ["whitespace", ` sk_${"A".repeat(43)}`],
  ])("rejects %s", (_name, raw) => {
    expect(hashKey(raw)).toBeNull();
  });
});
