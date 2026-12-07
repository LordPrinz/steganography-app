import { cn } from "@/lib/utils.ts";

const COLUMNS = 16;

/**
 * Deterministic pseudo-random bits (a small LCG), so the server and the browser draw the same grid and
 * hydration stays quiet.
 */
function bits(count: number, seed: number): number[] {
  const out: number[] = [];
  let state = seed;
  for (let i = 0; i < count; i++) {
    state = (state * 1103515245 + 12345) % 2147483648;
    out.push((state >> 16) & 1);
  }
  return out;
}

/** Cells that carry the payload: a diagonal-ish trail, like bits scattered by a placement key. */
function isPayload(index: number, rows: number): boolean {
  const row = Math.floor(index / COLUMNS);
  const col = index % COLUMNS;
  return (col * 7 + row * 5) % 11 === 0 && row < rows;
}

/** Decorative bit plane 0 of an image, with the payload cells flickering as if being written. */
export function BitPlane({
  rows = 8,
  seed = 42,
  className,
}: {
  rows?: number;
  seed?: number;
  className?: string;
}) {
  const plane = bits(rows * COLUMNS, seed);
  return (
    <div className={cn("bitgrid", className)} aria-hidden="true">
      {plane.map((bit, i) => (
        <span
          // biome-ignore lint/suspicious/noArrayIndexKey: a fixed grid
          key={i}
          data-bit={bit}
          data-payload={isPayload(i, rows) ? "" : undefined}
        />
      ))}
    </div>
  );
}
