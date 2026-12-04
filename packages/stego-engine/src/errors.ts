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
    cause?: unknown,
  ) {
    super(`${failed} of ${total} bits cannot survive rounding to 8-bit pixels`, { cause });
    this.name = "CoverUnsuitableError";
    this.layer = layer;
  }
}
