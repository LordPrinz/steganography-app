import type { ConfiguredMethod, RgbaImage } from "../types.ts";

type BlockGrid = NonNullable<ReturnType<NonNullable<ConfiguredMethod["slotBlocks"]>>>;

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
  return new Bun.CryptoHasher("sha256", key).update(message).digest();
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
    const out = hmac(seed, hasher);
    const words = new DataView(out.buffer, out.byteOffset, out.byteLength);
    for (let offset = 0; offset < 32; offset += 4) yield words.getUint32(offset, false);
  }
}

/**
 * The key's permutation of `0..capacity-1`, produced lazily: a Fisher-Yates shuffle run only as far
 * as asked. Step `i` draws `r` below `capacity - i` by rejection sampling and takes the value at
 * `i + r`. Swaps live in a sparse map, so the cost is the number of steps taken, not `capacity`,
 * and the first `n` entries do not depend on how far the shuffle was run. Asking for a longer
 * prefix continues where the last call stopped.
 */
class PermutationPrefix {
  private readonly stream: Generator<number, never>;
  private readonly moved = new Map<number, number>();
  private positions = new Uint32Array(0);
  private done = 0;

  constructor(
    seed: Uint8Array,
    private readonly capacity: number,
  ) {
    this.stream = draws(seed);
  }

  first(count: number): Uint32Array {
    if (count > this.positions.length) {
      const grown = new Uint32Array(Math.max(count, this.positions.length * 2));
      grown.set(this.positions);
      this.positions = grown;
    }
    for (; this.done < count; this.done++) {
      const i = this.done;
      const remaining = this.capacity - i;
      const limit = Math.floor(TWO_POW_32 / remaining) * remaining;
      let draw = this.stream.next().value;
      while (draw >= limit) draw = this.stream.next().value;
      const j = i + (draw % remaining);
      this.positions[i] = this.moved.get(j) ?? j;
      this.moved.set(j, this.moved.get(i) ?? i);
    }
    return this.positions.subarray(0, count);
  }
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
 * Embedding changes only the pixels of the slots it writes. A method that reports `slotBlocks`
 * has those slots' pixel blocks moved into a small image, embedded there and moved back, so the
 * rest of the image stays byte for byte as it was. Other methods get the slots below the highest
 * chosen one embedded together, the unchosen ones with the values the image already carries. Throws
 * `InvalidKeyError` for a key that is not 32 bytes.
 */
export function keyed(method: ConfiguredMethod, key: Uint8Array): ConfiguredMethod {
  if (!(key instanceof Uint8Array) || key.length !== KEY_BYTES) throw new InvalidKeyError();
  const seed = placementSeed(key, method.id);
  const cache = new Map<number, PermutationPrefix>();

  function positionsFor(capacity: number, count: number): Uint32Array {
    let permutation = cache.get(capacity);
    if (permutation) cache.delete(capacity);
    else permutation = new PermutationPrefix(seed, capacity);
    if (cache.size >= CACHED_CAPACITIES) cache.delete(cache.keys().next().value as number);
    cache.set(capacity, permutation);
    return permutation.first(count);
  }

  /** Bits the inner method must read or write to cover `positions`. */
  const span = (positions: Uint32Array) => positions.reduce((m, p) => (p >= m ? p + 1 : m), 0);

  /** Copies the `size` x `size` blocks of `slots`, in order, into a gathered image (padding blank). */
  function gather(image: RgbaImage, slots: Uint32Array, geometry: BlockGrid): RgbaImage {
    const { size, columns } = geometry;
    const across = Math.ceil(Math.sqrt(slots.length));
    const down = Math.ceil(slots.length / across);
    const width = across * size;
    const data = new Uint8ClampedArray(width * down * size * 4).fill(255);
    const rowBytes = size * 4;
    for (let k = 0; k < slots.length; k++) {
      const slot = slots[k] as number;
      const from = (Math.floor(slot / columns) * size * image.width + (slot % columns) * size) * 4;
      const to = (Math.floor(k / across) * size * width + (k % across) * size) * 4;
      for (let row = 0; row < size; row++) {
        const source = from + row * image.width * 4;
        data.set(image.data.subarray(source, source + rowBytes), to + row * width * 4);
      }
    }
    return { width, height: down * size, data };
  }

  function scatter(
    target: Uint8ClampedArray,
    width: number,
    gathered: RgbaImage,
    slots: Uint32Array,
    geometry: BlockGrid,
  ): void {
    const { size, columns } = geometry;
    const across = gathered.width / size;
    const rowBytes = size * 4;
    for (let k = 0; k < slots.length; k++) {
      const slot = slots[k] as number;
      const to = (Math.floor(slot / columns) * size * width + (slot % columns) * size) * 4;
      const from = (Math.floor(k / across) * size * gathered.width + (k % across) * size) * 4;
      for (let row = 0; row < size; row++) {
        const source = from + row * gathered.width * 4;
        target.set(gathered.data.subarray(source, source + rowBytes), to + row * width * 4);
      }
    }
  }

  return {
    id: method.id,
    capacityBits: (width, height) => method.capacityBits(width, height),
    embed: (image, bits) => {
      const capacity = method.capacityBits(image.width, image.height);
      assertWithin(bits.length, capacity);
      const positions = positionsFor(capacity, bits.length);
      const grid = method.slotBlocks?.(image.width, image.height);
      if (grid && bits.length > 0) {
        // Gathered block k carries frame bit k, so the inner method writes its own prefix.
        const stego = method.embed(gather(image, positions, grid), bits);
        const data = new Uint8ClampedArray(image.data);
        scatter(data, image.width, stego, positions, grid);
        return { width: image.width, height: image.height, data };
      }
      const slots = method.extract(image, span(positions));
      for (let i = 0; i < positions.length; i++) slots[positions[i] as number] = bits[i] as number;
      return method.embed(image, slots);
    },
    extract: (image, bitCount) => {
      const capacity = method.capacityBits(image.width, image.height);
      assertWithin(bitCount, capacity);
      const positions = positionsFor(capacity, bitCount);
      const grid = method.slotBlocks?.(image.width, image.height);
      if (grid && bitCount > 0) return method.extract(gather(image, positions, grid), bitCount);
      const slots = method.extract(image, span(positions));
      return Uint8Array.from(positions, (p) => slots[p] as number);
    },
  };
}
