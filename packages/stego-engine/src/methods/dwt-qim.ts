import {
  assertDwtQimParams,
  type DwtQimParams,
  dwtQimCapacityBits,
  dwtQimEmbed,
  dwtQimExtract,
} from "@stego/native";
import { type ConfiguredMethod, MethodId } from "../types.ts";

export type { DwtQimParams };

/**
 * Some bits cannot be made to survive rounding to 8-bit pixels on this cover (clamped black or
 * white). The cover is the problem, not the message: the carrier is unsuitable for this method.
 */
export class CoverUnsuitableError extends Error {
  /** Index of the layer in the `hideLayered` call; unset for a plain `hide`. */
  readonly layer: number | undefined;

  constructor(
    readonly failed: number,
    readonly total: number,
    layer?: number,
  ) {
    super(`${failed} of ${total} bits cannot survive rounding to 8-bit pixels`);
    this.name = "CoverUnsuitableError";
    this.layer = layer;
  }
}

/**
 * Haar DWT of the luminance with quantisation index modulation: one bit per coefficient of one
 * band (`LL`, `HL` or `LH`) at one level, quantised with `step`. Rounding to 8-bit pixels moves a
 * coefficient by up to 2^level / 2, so `step` must exceed 2^(level + 1) and, so that an LL target
 * always has room inside [0, 255 * 2^level], be at most 255; other steps are rejected. Clamping at black and white is handled by embedding, reading back and correcting. No
 * step above the bound failed on flat, near-saturated or noise covers in the tests, but this is
 * not proven for every image, so `embed` throws if a bit still cannot round-trip. The pixel loops
 * run in `@stego/native`.
 */
export function dwtQim(params: DwtQimParams): ConfiguredMethod {
  assertDwtQimParams(params);
  if (params.step <= 2 ** (params.level + 1)) {
    throw new RangeError(
      `step must exceed ${2 ** (params.level + 1)} at level ${params.level}, got ${params.step}`,
    );
  }
  return {
    id: MethodId.DwtQim,
    capacityBits: (width, height) => dwtQimCapacityBits(width, height, params.level),
    embed(image, bits) {
      const { image: stego, failed } = dwtQimEmbed(image, params, bits);
      if (failed > 0) {
        throw new CoverUnsuitableError(failed, bits.length);
      }
      return stego;
    },
    extract: (image, bitCount) => dwtQimExtract(image, params, bitCount),
    slotBlocks: (width) => ({ size: 2 ** params.level, columns: width >> params.level }),
  };
}
