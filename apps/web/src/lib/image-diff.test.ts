import { expect, test } from "bun:test";
import { differenceMap } from "./image-diff.ts";

test("amplifies channel differences, clamps, and counts changed pixels", () => {
  const before = new Uint8ClampedArray([10, 10, 10, 255, 0, 0, 0, 255, 200, 0, 0, 255]);
  const after = new Uint8ClampedArray([11, 10, 9, 255, 0, 0, 0, 0, 0, 0, 0, 255]);
  const out = new Uint8ClampedArray(before.length);
  const stats = differenceMap(before, after, 64, out);
  expect(Array.from(out)).toEqual([64, 0, 64, 255, 0, 0, 0, 255, 255, 0, 0, 255]);
  // Alpha is ignored: the second pixel is unchanged.
  expect(stats).toEqual({ changedPixels: 2, totalPixels: 3, maxDelta: 200 });
});

test("refuses images of different sizes", () => {
  expect(() => differenceMap(new Uint8ClampedArray(4), new Uint8ClampedArray(8), 1)).toThrow(
    RangeError,
  );
});
