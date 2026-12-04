import { cn } from "@/lib/utils.ts";

/**
 * How a method is drawn everywhere in the lab: colour, marker shape and line dash all differ, so no
 * series depends on colour alone. Colours are the `--lab-*` tokens.
 */
export const SERIES_STYLE = [
  { color: "var(--lab-1)", shape: "circle", dash: undefined },
  { color: "var(--lab-2)", shape: "square", dash: "7 4" },
  { color: "var(--lab-3)", shape: "diamond", dash: "2 4" },
] as const;

export type MarkerShape = (typeof SERIES_STYLE)[number]["shape"];

export function seriesStyle(index: number) {
  return SERIES_STYLE[index % SERIES_STYLE.length] ?? SERIES_STYLE[0];
}

/** The marker as SVG elements centred on (x, y). */
export function MarkerShapeSvg({
  shape,
  x,
  y,
  r,
  color,
  className,
}: {
  shape: MarkerShape;
  x: number;
  y: number;
  r: number;
  color: string;
  className?: string;
}) {
  const common = { fill: color, stroke: "var(--card)", strokeWidth: 1.5, className };
  if (shape === "circle") return <circle cx={x} cy={y} r={r} {...common} />;
  if (shape === "square")
    return <rect x={x - r} y={y - r} width={2 * r} height={2 * r} rx={1} {...common} />;
  return (
    <polygon
      points={`${x},${y - r * 1.3} ${x + r * 1.3},${y} ${x},${y + r * 1.3} ${x - r * 1.3},${y}`}
      {...common}
    />
  );
}

/** A small inline key swatch for a series: marker on a short line. */
export function SeriesKey({ index, className }: { index: number; className?: string }) {
  const style = seriesStyle(index);
  return (
    <svg
      aria-hidden
      width="26"
      height="12"
      viewBox="0 0 26 12"
      className={cn("shrink-0", className)}
    >
      <line
        x1="1"
        x2="25"
        y1="6"
        y2="6"
        stroke={style.color}
        strokeWidth="2"
        strokeDasharray={style.dash}
        strokeLinecap="round"
      />
      <MarkerShapeSvg shape={style.shape} x={13} y={6} r={3.6} color={style.color} />
    </svg>
  );
}
