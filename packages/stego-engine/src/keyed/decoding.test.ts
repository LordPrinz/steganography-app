import { describe, expect, test } from "bun:test";
import { CapacityExceededError, capacity, hide, MAX_MESSAGE_BYTES, reveal } from "../codec.ts";
import { hideLayered } from "../layered.ts";
import { createMethod, type MethodSelection } from "../registry.ts";
import { noiseImage } from "../testing/images.ts";
import type { ConfiguredMethod, RgbaImage } from "../types.ts";
import { InvalidKeyError } from "./keyed.ts";

const KEY = Uint8Array.from({ length: 32 }, (_, i) => i * 5 + 1);
const UNICODE = "zażółć gęślą jaźń ✓ 日本 🔑";

const cases: [string, MethodSelection][] = [
  ["lsb", { id: "lsb", params: { bitsPerChannel: 1 } }],
  ["lsb + hamming74", { id: "lsb", params: { bitsPerChannel: 2 }, ecc: { code: "hamming74" } }],
  ["dct-koch-zhao", { id: "dct-koch-zhao", params: {} }],
  [
    "dct-koch-zhao + repetition",
    { id: "dct-koch-zhao", params: {}, ecc: { code: "repetition", factor: 3 } },
  ],
  ["dwt-qim", { id: "dwt-qim", params: { band: "LL", level: 1, step: 24 } }],
  [
    "dwt-qim + hamming74",
    { id: "dwt-qim", params: { band: "LL", level: 1, step: 24 }, ecc: { code: "hamming74" } },
  ],
];

/** Seeded generator of 32-byte keys that are all different from `KEY`. */
function randomKeys(count: number): Uint8Array[] {
  let state = 0x9e3779b9;
  const next = () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    state >>>= 0;
    return state & 0xff;
  };
  return Array.from({ length: count }, () => Uint8Array.from({ length: 32 }, next));
}

const WRONG_KEYS = randomKeys(50);
if (WRONG_KEYS.some((wrong) => wrong.every((byte, i) => byte === KEY[i]))) {
  throw new Error("a wrong key equals KEY");
}
const cover = noiseImage(389, 259);

/** Copy of `image` with seeded noise: `rate` of the bytes change by up to `amplitude`. */
function disturb(image: RgbaImage, amplitude: number, rate: number, flipLsb = false): RgbaImage {
  const data = Uint8ClampedArray.from(image.data);
  let state = 0x1badb002;
  for (let i = 0; i < data.length; i++) {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    state >>>= 0;
    if (i % 4 === 3 || (state & 0xffff) / 0x10000 >= rate) continue;
    const old = data[i] as number;
    data[i] = flipLsb ? old ^ 1 : old + (((state >>> 16) % (2 * amplitude + 1)) - amplitude);
  }
  return { ...image, data };
}

/** Whatever the damage, the result is the original message or a refusal, never other text. */
function expectNeverWrong(result: ReturnType<typeof reveal>, message: string) {
  if (result.ok) expect(result.message).toBe(message);
  else expect(["corrupted", "no-message"]).toContain(result.error);
}

describe.each(cases)("keyed decoding with %s", (_name, selection) => {
  const method = (key?: Uint8Array) => createMethod(selection, key);

  test("the right key reveals the original message, Unicode included", () => {
    const stego = hide(cover, UNICODE, method(KEY));
    expect(reveal(stego, method(KEY))).toEqual({ ok: true, message: UNICODE });
  });

  test("50 random wrong keys never reveal, and the result carries no message text", () => {
    const stego = hide(cover, UNICODE, method(KEY));
    for (const wrong of WRONG_KEYS) {
      const result = reveal(stego, method(wrong));
      expect(result.ok).toBe(false);
      expect(["corrupted", "no-message", "method-mismatch"]).toContain(
        (result as { error: string }).error,
      );
      const json = JSON.stringify(result);
      for (const word of ["zażółć", "gęślą", "jaźń", "日本", "🔑"]) {
        expect(json).not.toContain(word);
      }
    }
  });

  test("no key on a keyed image reveals nothing", () => {
    const stego = hide(cover, UNICODE, method(KEY));
    expect(reveal(stego, method()).ok).toBe(false);
  });

  test("a key on an unkeyed image reveals nothing", () => {
    const stego = hide(cover, UNICODE, method());
    expect(reveal(stego, method()).ok).toBe(true);
    expect(reveal(stego, method(KEY)).ok).toBe(false);
  });

  test("a key on a clean image finds no message", () => {
    expect(reveal(cover, method(KEY))).toEqual({ ok: false, error: "no-message" });
  });

  test("an empty message round-trips with the key and is not revealed with another", () => {
    const stego = hide(cover, "", method(KEY));
    expect(reveal(stego, method(KEY))).toEqual({ ok: true, message: "" });
    expect(reveal(stego, method(WRONG_KEYS[0])).ok).toBe(false);
  });

  test("a message of exactly the capacity fits; one byte more is a CapacityExceededError", () => {
    const keyed = method(KEY);
    const limit = Math.min(MAX_MESSAGE_BYTES, capacity(cover.width, cover.height, keyed));
    const full = "x".repeat(limit);
    expect(reveal(hide(cover, full, keyed), keyed)).toEqual({ ok: true, message: full });
    expect(() => hide(cover, `${full}x`, keyed)).toThrow(CapacityExceededError);
  });

  test("keys of 0, 31 and 33 bytes are an InvalidKeyError", () => {
    for (const size of [0, 31, 33]) {
      expect(() => method(new Uint8Array(size))).toThrow(InvalidKeyError);
    }
  });

  describe("damaged stego images", () => {
    const stego = hide(cover, UNICODE, method(KEY));

    test("JPEG-like noise gives the original message or a refusal", () => {
      for (const amplitude of [1, 3, 8]) {
        expectNeverWrong(reveal(disturb(stego, amplitude, 1), method(KEY)), UNICODE);
      }
    });

    test("flipped low bits give the original message or a refusal", () => {
      for (const rate of [0.02, 0.25, 1]) {
        expectNeverWrong(reveal(disturb(stego, 0, rate, true), method(KEY)), UNICODE);
      }
    });

    test("a truncated image gives a refusal", () => {
      const height = Math.floor(cover.height / 2);
      const cut = { ...stego, height, data: stego.data.slice(0, cover.width * height * 4) };
      const result = reveal(cut, method(KEY));
      expect(result.ok).toBe(false);
    });
  });
});

describe.each(cases.filter(([, selection]) => selection.ecc))(
  "keyed decoding of mildly damaged images with %s",
  (_name, selection) => {
    test("a few flipped low bits are corrected and the message comes back", () => {
      const keyed = createMethod(selection, KEY);
      const stego = hide(cover, UNICODE, keyed);
      expect(reveal(disturb(stego, 0, 0.002, true), createMethod(selection, KEY))).toEqual({
        ok: true,
        message: UNICODE,
      });
    });
  },
);

describe("keyed decoding of damaged images, plain lsb", () => {
  const lsb = (key: Uint8Array) => createMethod({ id: "lsb", params: { bitsPerChannel: 1 } }, key);

  test("flipping a quarter of the low bits destroys the frame header", () => {
    const stego = hide(cover, UNICODE, lsb(KEY));
    const result = reveal(disturb(stego, 0, 0.25, true), lsb(KEY));
    expect(result).toEqual({ ok: false, error: "no-message" });
  });

  test("flipping every low bit leaves no message", () => {
    const stego = hide(cover, UNICODE, lsb(KEY));
    const result = reveal(disturb(stego, 0, 1, true), lsb(KEY));
    expect(result.ok).toBe(false);
  });
});

describe("keyed decoding at the maximum message size", () => {
  const lsb = (key: Uint8Array) => createMethod({ id: "lsb", params: { bitsPerChannel: 1 } }, key);

  test("MAX_MESSAGE_BYTES round-trips with the key and one byte more does not fit", () => {
    const big = noiseImage(600, 400);
    const method = lsb(KEY);
    expect(capacity(big.width, big.height, method)).toBeGreaterThan(MAX_MESSAGE_BYTES);
    const full = "m".repeat(MAX_MESSAGE_BYTES);
    const stego = hide(big, full, method);
    expect(reveal(stego, method)).toEqual({ ok: true, message: full });
    expect(reveal(stego, lsb(WRONG_KEYS[1] as Uint8Array)).ok).toBe(false);
    expect(() => hide(big, `${full}m`, method)).toThrow(CapacityExceededError);
  });
});

describe("keyed layers", () => {
  const layers: [string, MethodSelection, string][] = [
    ["dct", { id: "dct-koch-zhao", params: {} }, "layer one: dct"],
    ["dwt", { id: "dwt-qim", params: { band: "LL", level: 2, step: 40 } }, "layer two: dwt"],
    ["lsb", { id: "lsb", params: { bitsPerChannel: 1 } }, "layer three: lsb"],
  ];
  const image = noiseImage(512, 512);
  const methods = (key?: Uint8Array): ConfiguredMethod[] =>
    layers.map(([, selection]) => createMethod(selection, key));

  test("every layer reveals with the key and none with another key or none", () => {
    const keyed = methods(KEY);
    const stego = hideLayered(
      image,
      layers.map(([, , message], i) => ({ method: keyed[i] as ConfiguredMethod, message })),
    );
    keyed.forEach((method, i) => {
      expect(reveal(stego, method)).toEqual({ ok: true, message: layers[i]?.[2] as string });
    });
    for (const wrong of [...WRONG_KEYS.slice(0, 10), undefined]) {
      for (const method of methods(wrong)) {
        const result = reveal(stego, method);
        expect(result.ok).toBe(false);
        expect(JSON.stringify(result)).not.toContain("layer");
      }
    }
  });
});
