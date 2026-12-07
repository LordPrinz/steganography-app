import { describe, expect, test } from "bun:test";
import { AEAD_OVERHEAD_BYTES, createAead } from "./aead.ts";

const KEY = Buffer.from(Uint8Array.from({ length: 32 }, (_, i) => i + 3)).toString("base64");

describe("aead", () => {
  test("round-trips bytes and adds exactly the IV and tag", async () => {
    const aead = createAead(KEY, "bad key");
    const plain = crypto.getRandomValues(new Uint8Array(32));
    const sealed = await aead.seal(plain, "user_keys:a:b");
    expect(sealed).toHaveLength(32 + AEAD_OVERHEAD_BYTES);
    expect(await aead.open(sealed, "user_keys:a:b")).toEqual(plain);
    expect(await aead.open(sealed, "user_keys:a:c")).toBeNull();
    expect(await aead.open(sealed.subarray(0, 20), "user_keys:a:b")).toBeNull();
  });

  test("a placeholder key is refused with the caller's message", () => {
    expect(() => createAead(Buffer.alloc(32).toString("base64"), "KEK is bad")).toThrow(
      "KEK is bad",
    );
  });
});
