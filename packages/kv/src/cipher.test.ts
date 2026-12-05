import { describe, expect, test } from "bun:test";
import { createHandoffCipher, isHandoffKey } from "./cipher.ts";

const keyA = Buffer.from(Uint8Array.from({ length: 32 }, (_, i) => i + 1)).toString("base64");
const keyB = Buffer.from(Uint8Array.from({ length: 32 }, (_, i) => i + 100)).toString("base64");

describe("handoff cipher", () => {
  test("round-trips text, including non-ASCII and empty", async () => {
    const cipher = createHandoffCipher(keyA);
    for (const text of ["", "hello", "zażółć gęślą jaźń 🔐"]) {
      expect(await cipher.open(await cipher.seal(text, "op:1:key"), "op:1:key")).toBe(text);
    }
  });

  test("the plaintext never appears in the stored value and each seal uses a new IV", async () => {
    const cipher = createHandoffCipher(keyA);
    const a = await cipher.seal("needle-needle-needle", "aad");
    const b = await cipher.seal("needle-needle-needle", "aad");
    expect(a).not.toBe(b);
    expect(a).not.toContain("needle");
    expect(Buffer.from(a, "base64url").toString("latin1")).not.toContain("needle");
  });

  test("a wrong AAD does not open", async () => {
    const cipher = createHandoffCipher(keyA);
    const sealed = await cipher.seal("secret", "op:1:key");
    expect(await cipher.open(sealed, "op:2:key")).toBeNull();
  });

  test("a wrong key does not open", async () => {
    const sealed = await createHandoffCipher(keyA).seal("secret", "aad");
    expect(await createHandoffCipher(keyB).open(sealed, "aad")).toBeNull();
  });

  test("a tampered value does not open, whichever part changed", async () => {
    const cipher = createHandoffCipher(keyA);
    const bytes = Buffer.from(await cipher.seal("secret", "aad"), "base64url");
    for (const index of [0, 12, bytes.length - 1]) {
      const copy = Buffer.from(bytes);
      copy[index] = (copy[index] as number) ^ 1;
      expect(await cipher.open(copy.toString("base64url"), "aad")).toBeNull();
    }
    expect(
      await cipher.open(bytes.subarray(0, bytes.length - 1).toString("base64url"), "aad"),
    ).toBeNull();
  });

  test("malformed stored values read as absent", async () => {
    const cipher = createHandoffCipher(keyA);
    for (const raw of ["", "AAAA", "not base64!", "plain text"]) {
      expect(await cipher.open(raw, "aad")).toBeNull();
    }
  });

  test("only a strict 32-byte base64 key is accepted", () => {
    expect(isHandoffKey(keyA)).toBe(true);
    for (const bad of [
      "",
      "short",
      Buffer.alloc(31).toString("base64"),
      Buffer.alloc(33).toString("base64"),
      `${keyA}x`,
      Buffer.alloc(32, 1).toString("base64"),
      Buffer.alloc(32).toString("base64"),
    ]) {
      expect(isHandoffKey(bad)).toBe(false);
    }
    expect(() => createHandoffCipher("short")).toThrow(RangeError);
  });
});
