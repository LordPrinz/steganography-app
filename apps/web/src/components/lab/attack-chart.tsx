"use client";

import { useEffect, useId, useRef, useState } from "react";
import { MarkerShapeSvg, seriesStyle } from "@/components/lab/series-style.tsx";
import {
  type ChartModel,
  formatPercent,
  METRIC_INFO,
  type Metric,
  yMax,
  yTicks,
} from "@/lib/lab-results.ts";

const HEIGHT = 232;
const MARGIN = { top: 12, right: 14, bottom: 52, left: 46 };
/** Space between the first and last point and the plot edge, so end markers are not clipped. */
const INSET = 14;
const DODGE = 4;

/** Width of an element in px, kept current while it resizes. */
function useWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    setWidth(el.clientWidth);
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setWidth(Math.floor(entry.contentRect.width));
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  return [ref, width] as const;
}

/**
 * Success rate or bit error rate of every method along one attack, weakest setting on the left. A line
 * chart in plain SVG: hover, touch or the arrow keys read one column's values; the table below holds the
 * same numbers.
 */
export function AttackChart({ model, metric }: { model: ChartModel; metric: Metric }) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const titleId = useId();
  const [active, setActive] = useState<number | null>(null);
  const [focused, setFocused] = useState(false);

  const top = yMax(metric, model);
  const plotW = Math.max(0, width - MARGIN.left - MARGIN.right);
  const plotH = HEIGHT - MARGIN.top - MARGIN.bottom;
  const n = model.columns.length;
  const x = (i: number) =>
    MARGIN.left + (n === 1 ? plotW / 2 : INSET + (i * (plotW - 2 * INSET)) / (n - 1));
  const y = (v: number) => MARGIN.top + plotH - (v / top) * plotH;
  const dodge = (seriesIndex: number) => (seriesIndex - (model.series.length - 1) / 2) * DODGE;

  const ticks = yTicks(metric, top);
  // With many columns the labels would collide: show every k-th.
  const labelEvery = Math.max(1, Math.ceil((n * 34) / Math.max(plotW, 1)));

  function nearest(clientX: number, rect: DOMRect): number {
    const px = clientX - rect.left;
    let best = 0;
    for (let i = 1; i < n; i++) if (Math.abs(x(i) - px) < Math.abs(x(best) - px)) best = i;
    return best;
  }

  function onKeyDown(e: React.KeyboardEvent) {
    if (e.key === "ArrowRight") setActive((a) => Math.min(n - 1, (a ?? -1) + 1));
    else if (e.key === "ArrowLeft") setActive((a) => Math.max(0, (a ?? n) - 1));
    else if (e.key === "Home") setActive(0);
    else if (e.key === "End") setActive(n - 1);
    else if (e.key === "Escape") setActive(null);
    else return;
    e.preventDefault();
  }

  const column = active === null ? null : model.columns[active];

  return (
    <figure className="flex min-w-0 flex-col gap-2">
      <figcaption id={titleId} className="text-sm font-medium">
        {model.title}
      </figcaption>
      <div ref={ref} className="relative w-full">
        {width > 0 && (
          <svg
            width={width}
            height={HEIGHT}
            role="img"
            // biome-ignore lint/a11y/noNoninteractiveTabindex: the plot is read with the arrow keys
            tabIndex={0}
            aria-labelledby={titleId}
            aria-roledescription="chart"
            aria-describedby={`${titleId}-hint`}
            className="touch-pan-y rounded-md outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
            onKeyDown={onKeyDown}
            onFocus={() => {
              setFocused(true);
              setActive((a) => a ?? 0);
            }}
            onBlur={() => {
              setFocused(false);
              setActive(null);
            }}
            onPointerMove={(e) =>
              setActive(nearest(e.clientX, e.currentTarget.getBoundingClientRect()))
            }
            onPointerLeave={(e) => {
              if (e.pointerType !== "touch" && document.activeElement !== e.currentTarget)
                setActive(null);
            }}
          >
            <title>{`${model.title}: ${METRIC_INFO[metric].axis.toLowerCase()} by attack strength`}</title>
            {ticks.map((t) => (
              <g key={t}>
                <line
                  x1={MARGIN.left}
                  x2={width - MARGIN.right}
                  y1={y(t)}
                  y2={y(t)}
                  className="stroke-border"
                  strokeDasharray={t === 0 ? undefined : "2 4"}
                />
                <text
                  x={MARGIN.left - 8}
                  y={y(t)}
                  dy="0.32em"
                  textAnchor="end"
                  className="fill-muted-foreground text-[11px] tabular-nums"
                >
                  {formatPercent(t).replace(/\.0+%$/, "%")}
                </text>
              </g>
            ))}

            {model.columns.map((c, i) =>
              i % labelEvery === 0 ? (
                <text
                  key={c.key}
                  x={x(i)}
                  y={HEIGHT - MARGIN.bottom + 16}
                  textAnchor="middle"
                  className="fill-muted-foreground text-[11px] tabular-nums"
                >
                  {c.label}
                </text>
              ) : null,
            )}
            <text
              x={MARGIN.left + plotW / 2}
              y={HEIGHT - 6}
              textAnchor="middle"
              className="fill-muted-foreground text-[11px]"
            >
              {model.axisLabel}
            </text>
            <text
              transform={`translate(11 ${MARGIN.top + plotH / 2}) rotate(-90)`}
              textAnchor="middle"
              className="fill-muted-foreground text-[11px]"
            >
              {METRIC_INFO[metric].axis}
            </text>

            {active !== null && (
              <line
                x1={x(active)}
                x2={x(active)}
                y1={MARGIN.top}
                y2={MARGIN.top + plotH}
                className="stroke-foreground/30"
              />
            )}

            {model.series.map((s) => {
              const style = seriesStyle(s.index);
              const segments: string[] = [];
              let open = "";
              s.values.forEach((v, i) => {
                if (v === null) {
                  if (open) segments.push(open);
                  open = "";
                } else open += `${open ? "L" : "M"}${x(i) + dodge(s.index)},${y(v)}`;
              });
              if (open) segments.push(open);
              return (
                <g key={s.id}>
                  {(model.connect ? segments : []).map((d) => (
                    <path
                      key={d}
                      d={d}
                      fill="none"
                      stroke={style.color}
                      strokeWidth={2}
                      strokeDasharray={style.dash}
                      strokeLinejoin="round"
                      strokeLinecap="round"
                    />
                  ))}
                  {s.values.map((v, i) =>
                    v === null ? null : (
                      <MarkerShapeSvg
                        key={model.columns[i]?.key}
                        shape={style.shape}
                        x={x(i) + dodge(s.index)}
                        y={y(v)}
                        r={i === active ? 5.5 : 4}
                        color={style.color}
                      />
                    ),
                  )}
                </g>
              );
            })}
          </svg>
        )}

        {column && active !== null && width > 0 && (
          <div
            aria-hidden
            className="pointer-events-none absolute z-10 min-w-36 rounded-lg bg-popover px-2.5 py-2 text-xs text-popover-foreground shadow-md ring-1 ring-foreground/10"
            style={{
              top: MARGIN.top,
              ...(x(active) > width / 2
                ? { right: width - x(active) + 12 }
                : { left: x(active) + 12 }),
            }}
          >
            <p className="mb-1 font-medium">{column.title}</p>
            <ul className="flex flex-col gap-0.5">
              {model.series.map((s) => {
                const v = s.values[active];
                const style = seriesStyle(s.index);
                return (
                  <li key={s.id} className="flex items-center justify-between gap-4 tabular-nums">
                    <span className="flex items-center gap-1.5">
                      <svg width="10" height="10" aria-hidden>
                        <MarkerShapeSvg
                          shape={style.shape}
                          x={5}
                          y={5}
                          r={3.4}
                          color={style.color}
                        />
                      </svg>
                      {s.label}
                    </span>
                    <span className="font-medium">{v == null ? "no run" : formatPercent(v)}</span>
                  </li>
                );
              })}
            </ul>
          </div>
        )}
      </div>
      <p id={`${titleId}-hint`} className="sr-only">
        Use the left and right arrow keys to read each setting. The same values are in the results
        table.
      </p>
      <p className="sr-only" aria-live="polite">
        {column && focused
          ? `${column.title}: ${model.series
              .map(
                (s) =>
                  `${s.label} ${s.values[active ?? 0] == null ? "no run" : formatPercent(s.values[active ?? 0] as number)}`,
              )
              .join(", ")}`
          : ""}
      </p>
    </figure>
  );
}
