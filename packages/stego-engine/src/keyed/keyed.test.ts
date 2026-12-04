import { describe, expect, test } from "bun:test";
import { capacity, hide, reveal } from "../codec.ts";
import { withErrorCorrection } from "../ecc/code.ts";
import { hamming74 } from "../ecc/hamming74.ts";
import { dwtQim } from "../methods/dwt-qim.ts";
import { kochZhao } from "../methods/koch-zhao.ts";
import { lsb } from "../methods/lsb.ts";
import { createMethod } from "../registry.ts";
import { noiseImage } from "../testing/images.ts";
import type { ConfiguredMethod } from "../types.ts";
import { InvalidKeyError, keyed } from "./keyed.ts";

const KEY = Uint8Array.from({ length: 32 }, (_, i) => i);
const OTHER_KEY = Uint8Array.from({ length: 32 }, (_, i) => 255 - i);

/** Records the slots the wrapper writes, to read the permutation back through the public interface. */
function positionsOf(key: Uint8Array, capacity: number, count: number): number[] {
  const probe: ConfiguredMethod = {
    id: 1,
    capacityBits: () => capacity,
    extract: (_image, n) => new Uint8Array(n),
    embed: (image, bits) => {
      written = [...bits.keys()].filter((i) => bits[i] === 1);
      return image;
    },
  };
  let written: number[] = [];
  const image = noiseImage(1, 1);
  const marks = keyed(probe, key);
  // Embed a single 1 at frame index i and see which slot it lands on.
  return Array.from({ length: count }, (_, i) => {
    const bits = new Uint8Array(i + 1);
    bits[i] = 1;
    marks.embed(image, bits);
    return written[0] as number;
  });
}

describe("keyed placement", () => {
  test("fixed vector: key 0x00..0x1f, method id 1, capacity 1000", () => {
    // Computed independently with Python hmac/hashlib from the construction in ADR 10.
    expect(positionsOf(KEY, 1000, 8)).toEqual([445, 591, 749, 718, 664, 541, 745, 767]);
  });

  test("is deterministic and key dependent", () => {
    expect(positionsOf(KEY, 1000, 32)).toEqual(positionsOf(KEY, 1000, 32));
    expect(positionsOf(OTHER_KEY, 1000, 32)).not.toEqual(positionsOf(KEY, 1000, 32));
  });

  test("the positions are distinct and in range (a full permutation)", () => {
    const all = positionsOf(KEY, 97, 97);
    expect(new Set(all).size).toBe(97);
    expect(Math.max(...all)).toBe(96);
    expect(Math.min(...all)).toBe(0);
  });

  test("a prefix does not depend on how many positions are drawn", () => {
    expect(positionsOf(KEY, 5000, 10)).toEqual(positionsOf(KEY, 5000, 200).slice(0, 10));
  });

  test("keys of the wrong size or type are an InvalidKeyError", () => {
    for (const bad of [new Uint8Array(0), new Uint8Array(31), new Uint8Array(33)]) {
      expect(() => keyed(lsb({ bitsPerChannel: 1 }), bad)).toThrow(InvalidKeyError);
    }
    expect(() => keyed(lsb({ bitsPerChannel: 1 }), "x".repeat(32) as never)).toThrow(
      InvalidKeyError,
    );
  });

  test("out-of-range bit counts are a RangeError and the capacity is unchanged", () => {
    const inner = lsb({ bitsPerChannel: 1 });
    const method = keyed(inner, KEY);
    const image = noiseImage(8, 8);
    expect(method.capacityBits(8, 8)).toBe(inner.capacityBits(8, 8));
    expect(() => method.extract(image, method.capacityBits(8, 8) + 1)).toThrow(RangeError);
    expect(() => method.embed(image, new Uint8Array(method.capacityBits(8, 8) + 1))).toThrow(
      RangeError,
    );
  });

  test("lsb changes only the chosen slots", () => {
    const inner = lsb({ bitsPerChannel: 1 });
    const method = keyed(inner, KEY);
    const cover = noiseImage(32, 32);
    const bits = Uint8Array.from({ length: 40 }, (_, i) => (i * 7) & 1);
    const stego = method.embed(cover, bits);
    const before = inner.extract(cover, inner.capacityBits(32, 32));
    const after = inner.extract(stego, inner.capacityBits(32, 32));
    const changed = after.reduce((n, bit, i) => n + (bit !== before[i] ? 1 : 0), 0);
    expect(changed).toBeLessThanOrEqual(40);
  });

  const methods: [string, () => ConfiguredMethod][] = [
    ["lsb", () => lsb({ bitsPerChannel: 1 })],
    ["dct-koch-zhao", () => kochZhao()],
    ["dwt-qim", () => dwtQim({ band: "LL", level: 1, step: 24 })],
    ["lsb + Hamming(7,4)", () => withErrorCorrection(lsb({ bitsPerChannel: 2 }), hamming74())],
  ];

  describe.each(methods)("hide and reveal with %s", (_name, make) => {
    const cover = noiseImage(389, 259);
    const message = "keyed hello, zażółć";

    test("the right key reveals; a wrong key and no key never do", () => {
      const inner = make();
      const stego = hide(cover, message, keyed(inner, KEY));
      expect(reveal(stego, keyed(inner, KEY))).toEqual({ ok: true, message });
      for (const method of [keyed(inner, OTHER_KEY), inner]) {
        const result = reveal(stego, method);
        expect(result.ok).toBe(false);
        expect(JSON.stringify(result)).not.toContain("hello");
      }
      expect(capacity(cover.width, cover.height, keyed(inner, KEY))).toBe(
        capacity(cover.width, cover.height, inner),
      );
    });
  });

  test("createMethod puts the key under the error-correcting code", () => {
    const selection = {
      id: "lsb",
      params: { bitsPerChannel: 2 },
      ecc: { code: "hamming74" },
    } as const;
    const cover = noiseImage(100, 100);
    const stego = hide(cover, "layered key", createMethod(selection, KEY));
    expect(reveal(stego, createMethod(selection, KEY))).toEqual({
      ok: true,
      message: "layered key",
    });
    expect(reveal(stego, createMethod(selection)).ok).toBe(false);
    expect(() => createMethod(selection, new Uint8Array(5))).toThrow(InvalidKeyError);
  });
});
