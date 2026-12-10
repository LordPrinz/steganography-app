import { describe, expect, test } from "bun:test";
import {
  decodeReceipt,
  decodeRecipe,
  decodeSalt,
  encodeReceipt,
  encodeRecipe,
  encodeSalt,
  Receipt,
  Recipe,
} from "./receipt.ts";

const keyId = "0f1e2d3c-4b5a-4978-8695-a4b3c2d1e0f0";
const saltBytes = Uint8Array.from({ length: 16 }, (_, i) => 0xa0 + i);

describe("receipt", () => {
  test("round-trips a placement and has a fixed shape", () => {
    const salt = encodeSalt(saltBytes);
    expect(salt).toBe(Buffer.from(saltBytes).toString("base64url"));
    const receipt = encodeReceipt({ keyId, salt });
    expect(Receipt.safeParse(receipt).success).toBe(true);
    expect(receipt).toHaveLength(47);
    expect(decodeReceipt(receipt)).toEqual({ keyId, salt });
    // Version 1 first, then the uuid bytes and the salt.
    const raw = Buffer.from(receipt.slice(3), "base64url");
    expect(raw[0]).toBe(1);
    expect(raw.subarray(1, 17).toString("hex")).toBe(keyId.replaceAll("-", ""));
    expect(new Uint8Array(raw.subarray(17))).toEqual(saltBytes);
  });

  test("an unknown version or a malformed value is null", () => {
    const raw = Buffer.from(
      encodeReceipt({ keyId, salt: encodeSalt(saltBytes) }).slice(3),
      "base64url",
    );
    raw[0] = 2;
    expect(decodeReceipt(`rc_${raw.toString("base64url")}`)).toBeNull();
    for (const bad of [
      "",
      "rc_",
      "rc_" + "A".repeat(43),
      "xx_" + "A".repeat(44),
      "rc_" + "!".repeat(44),
    ]) {
      expect(decodeReceipt(bad)).toBeNull();
    }
  });

  test("salts must be canonical 16-byte base64url", () => {
    expect(decodeSalt(encodeSalt(saltBytes))).toEqual(saltBytes);
    expect(decodeSalt("A".repeat(22))).toEqual(new Uint8Array(16));
    expect(decodeSalt("A".repeat(21) + "B")).toBeNull();
    expect(decodeSalt("A".repeat(23))).toBeNull();
  });
});

describe("recipe", () => {
  const imageKey = Uint8Array.from({ length: 32 }, (_, i) => i);
  const placement = { keyId, salt: encodeSalt(saltBytes) };

  test("round-trips a placement and an image key and has a fixed shape", () => {
    const recipe = encodeRecipe({ placement, imageKey });
    expect(Recipe.safeParse(recipe).success).toBe(true);
    expect(recipe).toHaveLength(90);
    expect(recipe.startsWith("rp_")).toBe(true);
    expect(decodeRecipe(recipe)).toEqual({ placement, imageKey });
    // Version 1, the uuid bytes, the salt, then the image key.
    const raw = Buffer.from(recipe.slice(3), "base64url");
    expect(raw[0]).toBe(1);
    expect(raw.subarray(1, 17).toString("hex")).toBe(keyId.replaceAll("-", ""));
    expect(new Uint8Array(raw.subarray(17, 33))).toEqual(saltBytes);
    expect(new Uint8Array(raw.subarray(33))).toEqual(imageKey);
  });

  test("a receipt is not a recipe, and the reverse", () => {
    const receipt = encodeReceipt(placement);
    const recipe = encodeRecipe({ placement, imageKey });
    expect(decodeRecipe(receipt)).toBeNull();
    expect(decodeReceipt(recipe)).toBeNull();
  });

  test("an unknown version, a malformed value or a short image key is refused", () => {
    const raw = Buffer.from(encodeRecipe({ placement, imageKey }).slice(3), "base64url");
    raw[0] = 2;
    expect(decodeRecipe(`rp_${raw.toString("base64url")}`)).toBeNull();
    for (const bad of [
      "",
      "rp_",
      `rp_${"A".repeat(86)}`,
      `rp_${"A".repeat(86)}B`,
      `rp_${"!".repeat(87)}`,
    ]) {
      expect(decodeRecipe(bad)).toBeNull();
    }
    expect(() => encodeRecipe({ placement, imageKey: new Uint8Array(16) })).toThrow(RangeError);
  });
});
