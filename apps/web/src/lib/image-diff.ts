export interface DiffStats {
  /** Pixels whose R, G or B changed. */
  changedPixels: number;
  totalPixels: number;
  /** Largest change of one channel, 0–255. */
  maxDelta: number;
}

/**
 * Amplified per-channel difference of two RGBA images of the same size: |a - b| × `gain`, clamped to
 * 255, on an opaque black background. Stego changes are often ±1, invisible without the gain.
 */
export function differenceMap(
  before: Uint8ClampedArray,
  after: Uint8ClampedArray,
  gain: number,
  out: Uint8ClampedArray = new Uint8ClampedArray(before.length),
): DiffStats {
  if (before.length !== after.length || out.length !== before.length) {
    throw new RangeError("Images must have the same size");
  }
  let changedPixels = 0;
  let maxDelta = 0;
  for (let i = 0; i < before.length; i += 4) {
    let changed = false;
    for (let c = 0; c < 3; c++) {
      const delta = Math.abs((before[i + c] as number) - (after[i + c] as number));
      if (delta > 0) changed = true;
      if (delta > maxDelta) maxDelta = delta;
      out[i + c] = delta * gain;
    }
    out[i + 3] = 255;
    if (changed) changedPixels++;
  }
  return { changedPixels, totalPixels: before.length / 4, maxDelta };
}
