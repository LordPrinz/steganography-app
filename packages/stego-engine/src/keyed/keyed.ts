import type { ConfiguredMethod } from "../types.ts";

export const KEY_BYTES = 32;
const DOMAIN = new TextEncoder().encode("stego-app/placement/v1");
/** Permutations kept per configured method; one per image capacity in use is plenty. */
const CACHED_CAPACITIES = 4;
const TWO_POW_32 = 2 ** 32;

/** The key is not 32 bytes. The message never includes key material. */
export class InvalidKeyError extends Error {
  constructor() {
    super(`A key must be a Uint8Array of ${KEY_BYTES} bytes`);
    this.name = "InvalidKeyError";
  }
}

function hmac(key: Uint8Array, message: Uint8Array): Uint8Array {
  return new Bun.CryptoHasher("sha256", key).update(message).digest() as unknown as Uint8Array;
}

/** seed = HMAC-SHA-256(key, "stego-app/placement/v1" || method id byte). */
function placementSeed(key: Uint8Array, methodId: number): Uint8Array {
  const message = new Uint8Array(DOMAIN.length + 1);
  message.set(DOMAIN);
  message[DOMAIN.length] = methodId;
  return hmac(key, message);
}

/** u32 draws: blocks HMAC-SHA-256(seed, u64 big-endian counter) read as big-endian words. */
function* draws(seed: Uint8Array): Generator<number, never> {
  const counter = new DataView(new ArrayBuffer(8));
  const hasher = new Uint8Array(counter.buffer);
  for (let block = 0; ; block++) {
    counter.setUint32(4, block, false);
    const out = new DataView(hmac(seed, hasher).buffer.slice(0));
    for (let offset = 0; offset < 32; offset += 4) yield out.getUint32(offset, false);
  }
}

/**
 * The first `count` entries of the key's permutation of `0..capacity-1`: a Fisher-Yates shuffle
 * that stops after `count` steps. Step `i` draws `r` below `capacity - i` by rejection sampling and
 * takes the value at `i + r`. Swaps live in a sparse map, so the cost is `count`, not `capacity`,
 * and the first `n` entries do not depend on `count`.
 */
function permutationPrefix(seed: Uint8Array, capacity: number, count: number): Uint32Array {
  const stream = draws(seed);
  const moved = new Map<number, number>();
  const positions = new Uint32Array(count);
  for (let i = 0; i < count; i++) {
    const remaining = capacity - i;
    const limit = Math.floor(TWO_POW_32 / remaining) * remaining;
    let draw = stream.next().value;
    while (draw >= limit) draw = stream.next().value;
    const j = i + (draw % remaining);
    positions[i] = moved.get(j) ?? j;
    moved.set(j, moved.get(i) ?? i);
  }
  return positions;
}

function assertWithin(bitCount: number, capacity: number): void {
  if (bitCount > capacity) {
    throw new RangeError(`${bitCount} bits exceed the capacity of ${capacity} bits`);
  }
}

/**
 * `method` with its bit slots shuffled by a permutation only the holder of `key` can compute
 * (ADR 10). Bit `i` of the frame goes to slot `permutation[i]`; capacity is unchanged. A wrong key
 * reads other slots, so the codec sees a frame error.
 *
 * Embedding writes only the chosen slots; the slots below the highest one keep the values the
 * image already carries (read with the inner `extract` and written back). Throws
 * `InvalidKeyError` for a key that is not 32 bytes.
 */
export function keyed(method: ConfiguredMethod, key: Uint8Array): ConfiguredMethod {
  if (!(key instanceof Uint8Array) || key.length !== KEY_BYTES) throw new InvalidKeyError();
  const seed = placementSeed(key, method.id);
  const cache = new Map<number, Uint32Array>();

  function positionsFor(capacity: number, count: number): Uint32Array {
    const cached = cache.get(capacity);
    if (cached && cached.length >= count) return cached.subarray(0, count);
    const positions = permutationPrefix(seed, capacity, count);
    cache.delete(capacity);
    if (cache.size >= CACHED_CAPACITIES) cache.delete(cache.keys().next().value as number);
    cache.set(capacity, positions);
    return positions;
  }

  /** Bits the inner method must read or write to cover `positions`. */
  const span = (positions: Uint32Array) => positions.reduce((m, p) => (p >= m ? p + 1 : m), 0);

  return {
    id: method.id,
    capacityBits: (width, height) => method.capacityBits(width, height),
    embed: (image, bits) => {
      const capacity = method.capacityBits(image.width, image.height);
      assertWithin(bits.length, capacity);
      const positions = positionsFor(capacity, bits.length);
      const slots = method.extract(image, span(positions));
      for (let i = 0; i < positions.length; i++) slots[positions[i] as number] = bits[i] as number;
      return method.embed(image, slots);
    },
    extract: (image, bitCount) => {
      const capacity = method.capacityBits(image.width, image.height);
      assertWithin(bitCount, capacity);
      const positions = positionsFor(capacity, bitCount);
      const slots = method.extract(image, span(positions));
      return Uint8Array.from(positions, (p) => slots[p] as number);
    },
  };
}
