import { describe, expect, test } from "bun:test";
import { MethodSelection } from "@stego/contracts";
import { formatParams, formatResult, formatSelection } from "./operation-format.ts";

const sel = (input: unknown) => MethodSelection.parse(input);

test("formatSelection names the method, its parameters and the code", () => {
  expect(formatSelection(sel({ id: "lsb" }))).toBe("LSB · 1 bit/channel");
  expect(formatSelection(sel({ id: "dct-koch-zhao", ecc: { code: "hamming74" } }))).toBe(
    "DCT · strength 40 · Hamming (7,4)",
  );
  expect(formatSelection(sel({ id: "dwt-qim", ecc: { code: "repetition", factor: 5 } }))).toBe(
    "DWT · LL, level 2, step 32 · repetition ×5",
  );
});

describe("formatParams", () => {
  test("encode lists every layer", () => {
    expect(
      formatParams({
        type: "encode",
        params: { layers: [sel({ id: "lsb" }), sel({ id: "dwt-qim" })] },
      }),
    ).toEqual(["LSB · 1 bit/channel", "DWT · LL, level 2, step 32"]);
  });

  test("decode handles auto, one method and a list", () => {
    expect(formatParams({ type: "decode", params: { method: "auto" } })).toEqual([
      "Auto: every method with defaults",
    ]);
    expect(formatParams({ type: "decode", params: { method: { id: "lsb" } } })).toEqual([
      "LSB · 1 bit/channel",
    ]);
    expect(
      formatParams({
        type: "decode",
        params: { method: [{ id: "lsb" }, { id: "dct-koch-zhao" }] },
      }),
    ).toEqual(["LSB · 1 bit/channel", "DCT · strength 40"]);
  });

  test("unparseable parameters are left out", () => {
    expect(formatParams({ type: "encode", params: { layers: "nope" } })).toEqual([]);
    expect(formatParams({ type: "experiment", params: {} })).toEqual([]);
  });
});

describe("formatResult", () => {
  test("encode: quality and payload", () => {
    expect(
      formatResult({
        result: {
          kind: "encode",
          layers: [
            { method: "lsb", messageBytes: 9, capacityBytes: 100 },
            { method: "dwt-qim", messageBytes: 4, capacityBytes: 50 },
          ],
          psnr: 54.559,
          ssim: 0.99998,
          encodeMs: 17,
        },
      }),
    ).toBe("PSNR 54.6 dB · SSIM 1.0000 · 13 B in 2 layers");
  });

  test("decode: what was found", () => {
    const attempt = {
      outcome: "no-message" as const,
      messageBytes: null,
      bitsRead: 64,
      capacityBytes: 10,
      decodeMs: 1,
    };
    expect(
      formatResult({
        result: {
          kind: "decode",
          attempts: [{ ...attempt, method: "lsb" }],
          detected: null,
          found: [],
        },
      }),
    ).toBe("No message (1 method tried)");
    expect(
      formatResult({
        result: {
          kind: "decode",
          attempts: [],
          detected: "lsb",
          found: ["lsb", "dwt-qim"],
        },
      }),
    ).toBe("Found: LSB, DWT");
  });

  test("null without a result", () => {
    expect(formatResult({ result: null })).toBeNull();
  });
});
