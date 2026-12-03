import { describe, expect, test } from "bun:test";
import { MethodSelection } from "@stego/contracts";
import { capacityBytes, MAX_MESSAGE_BYTES, messageBytes } from "./capacity.ts";

const sel = (input: unknown) => MethodSelection.parse(input);

describe("capacityBytes", () => {
  test("LSB: three channels times bits per channel, minus the frame", () => {
    // 100 x 100 x 3 bits = 30 000 bits = 3 750 bytes, 12 of them frame.
    expect(capacityBytes(100, 100, sel({ id: "lsb" }))).toBe(3738);
    expect(capacityBytes(100, 100, sel({ id: "lsb", params: { bitsPerChannel: 2 } }))).toBe(7488);
  });

  test("DCT: one bit per whole 8 x 8 block", () => {
    // 64 x 64 blocks = 4 096 bits = 512 bytes.
    expect(capacityBytes(519, 512, sel({ id: "dct-koch-zhao" }))).toBe(500);
  });

  test("DWT: one bit per coefficient of the level's band", () => {
    // Level 2: 128 x 128 = 16 384 bits = 2 048 bytes.
    expect(capacityBytes(512, 515, sel({ id: "dwt-qim" }))).toBe(2036);
    expect(capacityBytes(512, 512, sel({ id: "dwt-qim", params: { level: 3, step: 32 } }))).toBe(
      500,
    );
  });

  test("error correction shrinks capacity by the code rate", () => {
    // 4 096 coded bits.
    const repetition = sel({ id: "dct-koch-zhao", ecc: { code: "repetition", factor: 3 } });
    expect(capacityBytes(512, 512, repetition)).toBe(Math.floor(1365 / 8) - 12);
    const hamming = sel({ id: "dct-koch-zhao", ecc: { code: "hamming74" } });
    expect(capacityBytes(512, 512, hamming)).toBe(Math.floor((585 * 4) / 8) - 12);
  });

  test("never negative and never above the codec's cap", () => {
    expect(capacityBytes(8, 8, sel({ id: "dct-koch-zhao" }))).toBe(0);
    expect(capacityBytes(4096, 4096, sel({ id: "lsb", params: { bitsPerChannel: 8 } }))).toBe(
      MAX_MESSAGE_BYTES,
    );
  });
});

test("messageBytes counts UTF-8 bytes", () => {
  expect(messageBytes("abc")).toBe(3);
  expect(messageBytes("zażółć")).toBe(10);
  expect(messageBytes("🙂")).toBe(4);
});
