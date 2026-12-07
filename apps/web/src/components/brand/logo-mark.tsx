import { cn } from "@/lib/utils.ts";

/** Opacity of each pixel in the 3x3 mark; the last one carries the hidden bit. */
const CELLS = [0.9, 0.35, 0.65, 0.5, 0.95, 0.3, 0.7, 0.45] as const;

/** A 3x3 block of pixels; the bottom-right one is the least significant bit, in the signal colour. */
export function LogoMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" className={cn("size-6 shrink-0", className)}>
      {CELLS.map((opacity, i) => (
        <rect
          // biome-ignore lint/suspicious/noArrayIndexKey: a fixed grid
          key={i}
          x={(i % 3) * 8}
          y={Math.floor(i / 3) * 8}
          width="7"
          height="7"
          rx="1"
          fill="currentColor"
          opacity={opacity}
        />
      ))}
      <rect x="16" y="16" width="7" height="7" rx="1" className="fill-signal" />
    </svg>
  );
}
