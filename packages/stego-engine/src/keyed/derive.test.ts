import { describe, expect, test } from "bun:test";
import { hkdfSync } from "node:crypto";
import { hide, reveal } from "../codec.ts";
import { hideLayered } from "../layered.ts";
import { createMethod, type MethodSelection } from "../registry.ts";
import { noiseImage } from "../testing/images.ts";
import type { ConfiguredMethod } from "../types.ts";
import { deriveImageKey, PLACEMENT_SALT_BYTES } from "./derive.ts";
import { InvalidKeyError, keyed } from "./keyed.ts";

const USER_KEY = Uint8Array.from({ length: 32 }, (_, i) => i);
const OTHER_USER_KEY = Uint8Array.from({ length: 32 }, (_, i) => 255 - i);
const SALT = Uint8Array.from({ length: 16 }, (_, i) => 0xa0 + i);
const OTHER_SALT = Uint8Array.from({ length: 16 }, (_, i) => 0x10 + i);
const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString("hex");

/** Slots the keyed wrapper picks for the first `count` frame bits, read through the public interface. */
function positionsOf(key: Uint8Array, capacity: number, count: number): number[] {
  let written: number[] = [];
  const probe: ConfiguredMethod = {
    id: 1,
    capacityBits: () => capacity,
    extract: (_image, n) => new Uint8Array(n),
    embed: (image, bits) => {
      written = [...bits.keys()].filter((i) => bits[i] === 1);
      return image;
    },
  };
  const marks = keyed(probe, key);
  const image = noiseImage(1, 1);
  return Array.from({ length: count }, (_, i) => {
    const bits = new Uint8Array(i + 1);
    bits[i] = 1;
    marks.embed(image, bits);
    return written[0] as number;
  });
}

describe("deriveImageKey", () => {
  test("fixed vector: user key 0x00..0x1f, salt 0xa0..0xaf", () => {
    // Computed independently with Python hmac/hashlib (RFC 5869, empty extract salt).
    expect(hex(deriveImageKey(USER_KEY, SALT))).toBe(
      "4cf35d8605c5dca0d3871d071fdcf6fa1febbd2719937c26c7ced49bedf66528",
    );
  });

  test("matches node:crypto HKDF for random inputs", () => {
    for (let i = 0; i < 20; i++) {
      const key = crypto.getRandomValues(new Uint8Array(32));
      const salt = crypto.getRandomValues(new Uint8Array(PLACEMENT_SALT_BYTES));
      const info = Buffer.concat([Buffer.from("stego-app/image-key/v1"), salt]);
      const expected = new Uint8Array(hkdfSync("sha256", key, new Uint8Array(0), info, 32));
      expect(hex(deriveImageKey(key, salt))).toBe(hex(expected));
    }
  });

  test("is deterministic and depends on both the key and the salt", () => {
    const base = hex(deriveImageKey(USER_KEY, SALT));
    expect(hex(deriveImageKey(USER_KEY, SALT))).toBe(base);
    expect(hex(deriveImageKey(USER_KEY, OTHER_SALT))).not.toBe(base);
    expect(hex(deriveImageKey(OTHER_USER_KEY, SALT))).not.toBe(base);
    expect(deriveImageKey(USER_KEY, SALT)).toHaveLength(32);
  });

  test("inputs of the wrong size are rejected without echoing them", () => {
    for (const bad of [new Uint8Array(0), new Uint8Array(31), new Uint8Array(33)]) {
      expect(() => deriveImageKey(bad, SALT)).toThrow(InvalidKeyError);
    }
    expect(() => deriveImageKey("k".repeat(32) as never, SALT)).toThrow(InvalidKeyError);
    for (const bad of [new Uint8Array(0), new Uint8Array(15), new Uint8Array(17)]) {
      expect(() => deriveImageKey(USER_KEY, bad)).toThrow(RangeError);
    }
  });

  test("two salts give different positions for the same user and capacity", () => {
    const a = positionsOf(deriveImageKey(USER_KEY, SALT), 100_000, 200);
    const b = positionsOf(deriveImageKey(USER_KEY, OTHER_SALT), 100_000, 200);
    expect(a).not.toEqual(b);
    // Random 200-element subsets of 100 000 slots share about 0.4 elements; a shared layout shares 200.
    const shared = a.filter((p) => new Set(b).has(p)).length;
    expect(shared).toBeLessThan(10);
  });

  test("one user, two images of one size: the frames share only chance slots", () => {
    // LSB, 1 bit per channel on 256 x 256: 196 608 slots; a 64-byte message is a 608-bit frame. Two
    // independent placements share 608^2 / 196 608, about 1.9 slots, by chance; the same placement shares
    // all 608. Exact disjointness cannot hold for independent random placements, so this checks chance level.
    const capacity = 256 * 256 * 3;
    const frameBits = (64 + 12) * 8;
    const a = positionsOf(deriveImageKey(USER_KEY, SALT), capacity, frameBits);
    const b = new Set(positionsOf(deriveImageKey(USER_KEY, OTHER_SALT), capacity, frameBits));
    expect(a.filter((p) => b.has(p)).length).toBeLessThanOrEqual(8);
    // Without per-image keys both images would use the very same slots.
    expect(positionsOf(USER_KEY, capacity, frameBits)).toEqual(
      positionsOf(USER_KEY, capacity, frameBits),
    );
    // The probe embeds once per frame bit, so this is slow under a loaded full run.
  }, 30_000);
});

describe("hide and reveal with a per-image key", () => {
  const selections: MethodSelection[] = [
    { id: "lsb", params: { bitsPerChannel: 1 } },
    { id: "dct-koch-zhao", params: {} },
    { id: "dwt-qim", params: { band: "LL", level: 1, step: 24 } },
    { id: "lsb", params: { bitsPerChannel: 2 }, ecc: { code: "hamming74" } },
  ];
  const cover = noiseImage(389, 259);
  const message = "per-image hello, zażółć";

  test.each(selections.map((s) => [s.id + (s.ecc ? "+ecc" : ""), s] as const))(
    "%s: the right image key reveals; another salt, another user and the bare user key do not",
    (_name, selection) => {
      const imageKey = deriveImageKey(USER_KEY, SALT);
      const stego = hide(cover, message, createMethod(selection, imageKey));
      expect(reveal(stego, createMethod(selection, imageKey))).toEqual({ ok: true, message });
      for (const key of [
        deriveImageKey(USER_KEY, OTHER_SALT),
        deriveImageKey(OTHER_USER_KEY, SALT),
        USER_KEY,
      ]) {
        const result = reveal(stego, createMethod(selection, key));
        expect(result.ok).toBe(false);
        expect(JSON.stringify(result)).not.toContain("hello");
      }
    },
  );

  test("layers each keyed with the image key reveal; another salt reveals none", () => {
    const layered: MethodSelection[] = [
      { id: "dct-koch-zhao", params: {} },
      { id: "lsb", params: { bitsPerChannel: 1 } },
    ];
    const imageKey = deriveImageKey(USER_KEY, SALT);
    const stego = hideLayered(
      cover,
      layered.map((selection, i) => ({
        method: createMethod(selection, imageKey),
        message: `layer ${i}`,
      })),
    );
    layered.forEach((selection, i) => {
      expect(reveal(stego, createMethod(selection, imageKey))).toEqual({
        ok: true,
        message: `layer ${i}`,
      });
      expect(reveal(stego, createMethod(selection, deriveImageKey(USER_KEY, OTHER_SALT))).ok).toBe(
        false,
      );
    });
  });
});
