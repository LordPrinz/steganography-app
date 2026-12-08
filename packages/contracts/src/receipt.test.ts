import { describe, expect, test } from "bun:test";
import { decodeReceipt, decodeSalt, encodeReceipt, encodeSalt, Receipt } from "./receipt.ts";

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
