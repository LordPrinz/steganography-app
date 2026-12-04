import { describe, expect, test } from "bun:test";
import { capacity, hide, reveal } from "../codec.ts";
import { withErrorCorrection } from "../ecc/code.ts";
import { hamming74 } from "../ecc/hamming74.ts";
import { dwtQim } from "../methods/dwt-qim.ts";
import { kochZhao } from "../methods/koch-zhao.ts";
import { lsb } from "../methods/lsb.ts";
import { psnr } from "../metrics.ts";
import { createMethod } from "../registry.ts";
import { noiseImage } from "../testing/images.ts";
import type { ConfiguredMethod, MethodId, RgbaImage } from "../types.ts";
import { InvalidKeyError, keyed } from "./keyed.ts";

const KEY = Uint8Array.from({ length: 32 }, (_, i) => i);
const OTHER_KEY = Uint8Array.from({ length: 32 }, (_, i) => 255 - i);

/** Records the slots the wrapper writes, to read the permutation back through the public interface. */
function positionsOf(key: Uint8Array, capacity: number, count: number, id: MethodId = 1): number[] {
  const probe: ConfiguredMethod = {
    id,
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

/** A smooth gradient, like a photo, so plain and keyed PSNR are comparable. */
function gradientImage(width: number, height: number) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      const v = 128 + 60 * Math.sin(x / 17) + 40 * Math.cos(y / 23) + ((x * 7 + y * 13) % 11);
      data[i] = v;
      data[i + 1] = v * 0.9;
      data[i + 2] = v * 0.8;
      data[i + 3] = 255;
    }
  }
  return { width, height, data };
}

/** Blocks of `size` x `size` pixels that differ between two images. */
function changedBlocks(a: RgbaImage, b: RgbaImage, size: number): number {
  let changed = 0;
  for (let by = 0; by + size <= a.height; by += size) {
    for (let bx = 0; bx + size <= a.width; bx += size) {
      let differs = false;
      for (let y = by; y < by + size && !differs; y++) {
        for (let x = bx; x < bx + size; x++) {
          const i = (y * a.width + x) * 4;
          if (a.data.subarray(i, i + 4).some((value, c) => value !== b.data[i + c])) {
            differs = true;
            break;
          }
        }
      }
      if (differs) changed++;
    }
  }
  return changed;
}

describe("keyed embedding touches only the payload regions", () => {
  const cover = gradientImage(512, 512);
  const message = "a short secret message of about sixty-four characters, no more!!";
  const payloadBits = (message.length + 12) * 8;

  const cases: [string, ConfiguredMethod, number][] = [
    ["dct-koch-zhao", kochZhao(), 8],
    ["dwt-qim level 1", dwtQim({ band: "LL", level: 1, step: 24 }), 2],
    ["dwt-qim level 2 HL", dwtQim({ band: "HL", level: 2, step: 32 }), 4],
  ];

  test.each(cases)("%s: changed blocks are bounded by the frame bits", (_name, inner, size) => {
    const stego = hide(cover, message, keyed(inner, KEY));
    expect(reveal(stego, keyed(inner, KEY))).toEqual({ ok: true, message });
    const blocks = Math.floor(cover.width / size) * Math.floor(cover.height / size);
    const changed = changedBlocks(cover, stego, size);
    expect(changed).toBeGreaterThan(0);
    expect(changed).toBeLessThanOrEqual(payloadBits);
    expect(changed).toBeLessThan(blocks / 2);
  });

  test.each(cases.slice(0, 2))("%s: keyed PSNR is within 1 dB of plain", (_name, inner) => {
    const plain = psnr(cover, hide(cover, message, inner));
    const withKey = psnr(cover, hide(cover, message, keyed(inner, KEY)));
    expect(Math.abs(plain - withKey)).toBeLessThan(1);
  });

  test("a clamped dwt-qim cover embeds keyed", () => {
    const white = { width: 128, height: 128, data: new Uint8ClampedArray(128 * 128 * 4).fill(255) };
    const inner = dwtQim({ band: "LL", level: 1, step: 48 });
    const stego = hide(white, "clamped", keyed(inner, KEY));
    expect(reveal(stego, keyed(inner, KEY))).toEqual({ ok: true, message: "clamped" });
  });

  const ecc: [string, () => ConfiguredMethod][] = [
    ["dct-koch-zhao", () => kochZhao()],
    ["dwt-qim", () => dwtQim({ band: "LL", level: 1, step: 24 })],
  ];
  test.each(ecc)("error correction over keyed %s round-trips", (_name, make) => {
    const method = withErrorCorrection(keyed(make(), KEY), hamming74());
    const stego = hide(gradientImage(256, 256), "ecc over key", method);
    expect(reveal(stego, method)).toEqual({ ok: true, message: "ecc over key" });
    expect(reveal(stego, withErrorCorrection(keyed(make(), OTHER_KEY), hamming74())).ok).toBe(
      false,
    );
  });

  test("a growing request extends the cached permutation", () => {
    expect(positionsOf(KEY, 5000, 300).slice(0, 100)).toEqual(positionsOf(KEY, 5000, 100));
  });
});

/** A cover with about one pixel in seven clamped to black or white, alpha 200. */
function partlySaturated(width: number, height: number): RgbaImage {
  const data = new Uint8ClampedArray(width * height * 4);
  let s = 1;
  for (let i = 0; i < width * height; i++) {
    s = (s * 1103515245 + 12345) >>> 0;
    const v = (s >> 8) % 7 === 0 ? ((s >> 12) & 1 ? 255 : 0) : (s >> 16) & 255;
    data[i * 4] = v;
    data[i * 4 + 1] = (v * 3 + ((s >> 4) & 15)) & 255;
    data[i * 4 + 2] = (v + ((s >> 9) & 7)) & 255;
    data[i * 4 + 3] = 200;
  }
  return { width, height, data };
}

describe("keyed block equivalence", () => {
  const EQ_KEY = Uint8Array.from({ length: 32 }, (_, i) => i * 3);
  const methods: [string, ConfiguredMethod, number][] = [
    ["koch-zhao", kochZhao(), 8],
    ["dwt LL1", dwtQim({ band: "LL", level: 1, step: 24 }), 2],
    ["dwt HL2", dwtQim({ band: "HL", level: 2, step: 40 }), 4],
    ["dwt LH3", dwtQim({ band: "LH", level: 3, step: 60 }), 8],
    ["dwt LL4", dwtQim({ band: "LL", level: 4, step: 100 }), 16],
  ];
  const sizes: [number, number][] = [
    [203, 131],
    [257, 300],
  ];
  const cases = methods.flatMap(([name, method, size]) =>
    sizes.map(([w, h]) => [`${name} ${w}x${h}`, method, size, w, h] as const),
  );

  test.each(cases)("%s matches an in-place prefix embed per block", (_name, method, size, w, h) => {
    const cover = partlySaturated(w, h);
    const n = Math.min(37, method.capacityBits(w, h));
    const bits = Uint8Array.from({ length: n }, (_, i) => (i * 7 + 3) & 1);
    const positions = positionsOf(EQ_KEY, method.capacityBits(w, h), n, method.id);
    const out = keyed(method, EQ_KEY).embed(cover, bits);
    const columns = (method.slotBlocks as NonNullable<typeof method.slotBlocks>)(w, h).columns;
    const high = Math.max(...positions) + 1;

    // Each chosen block equals the same block of an ordinary embed with that bit alone at its slot.
    for (let k = 0; k < n; k++) {
      const slot = positions[k] as number;
      const slots = new Uint8Array(high);
      slots[slot] = bits[k] as number;
      const reference = method.embed(cover, slots);
      const bx = (slot % columns) * size;
      const by = Math.floor(slot / columns) * size;
      for (let y = by; y < by + size; y++) {
        for (let x = bx; x < bx + size; x++) {
          for (let c = 0; c < 4; c++) {
            const at = (y * w + x) * 4 + c;
            expect(out.data[at]).toBe(reference.data[at] as number);
          }
        }
      }
    }

    // Unchosen blocks, the remainder strip and alpha are byte for byte the cover.
    const chosen = new Set(positions);
    const rows = Math.floor(h / size);
    let changed = 0;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const slot = Math.floor(y / size) * columns + Math.floor(x / size);
        const inChosen = x < columns * size && y < rows * size && chosen.has(slot);
        for (let c = 0; c < 4; c++) {
          const at = (y * w + x) * 4 + c;
          if ((!inChosen || c === 3) && out.data[at] !== cover.data[at]) changed++;
        }
      }
    }
    expect(changed).toBe(0);
    expect(Array.from(keyed(method, EQ_KEY).extract(out, n))).toEqual(Array.from(bits));
  });
});
