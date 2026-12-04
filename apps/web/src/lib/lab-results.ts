import type {
  AttackGroup,
  Experiment,
  ExperimentAggregate,
  ExperimentResult,
  ExperimentVariant,
  ImageDetail,
  Scenario,
  StegoMethod,
} from "@stego/contracts";
import { describeScenario, shortScenario } from "@/lib/lab-scenarios.ts";
import { METHOD_INFO } from "@/lib/methods.ts";

type Ecc = ExperimentVariant["ecc"];

const ECC_NAME: Record<NonNullable<Ecc>, string> = {
  repetition: "repetition",
  hamming74: "Hamming (7,4)",
};

/** "DCT", or "DCT + Hamming (7,4)" when an error-correcting code is in play. */
export function seriesLabel(method: StegoMethod, ecc: Ecc): string {
  return ecc ? `${METHOD_INFO[method].short} + ${ECC_NAME[ecc]}` : METHOD_INFO[method].short;
}

export const seriesId = (method: StegoMethod, ecc: Ecc): string => `${method}|${ecc ?? ""}`;

export interface Series {
  id: string;
  label: string;
  /** Position in the experiment: picks the colour and the marker. */
  index: number;
}

/** One series per method the experiment embedded with, in request order. */
export function listSeries(result: Pick<ExperimentResult, "methods">): Series[] {
  return result.methods.map((m, index) => ({
    id: seriesId(m.method, m.ecc),
    label: seriesLabel(m.method, m.ecc),
    index,
  }));
}

export type Metric = "success" | "ber";

export const METRIC_INFO: Record<Metric, { label: string; axis: string }> = {
  success: { label: "Success", axis: "Messages recovered" },
  ber: { label: "Bit errors", axis: "Bit error rate" },
};

export interface ChartColumn {
  key: string;
  /** Short tick text, e.g. "q75". */
  label: string;
  /** Full words for tooltips and screen readers, e.g. "JPEG q75". */
  title: string;
}

export interface ChartSeries extends Series {
  /** One value per column, 0–1; null where this method has no run. */
  values: (number | null)[];
}

export interface ChartModel {
  group: Exclude<AttackGroup, "none">;
  title: string;
  /** What the x axis means: strength rises left to right. */
  axisLabel: string;
  /** Join the points of a series with a line; chained attacks have no order, so they stay apart. */
  connect: boolean;
  columns: ChartColumn[];
  series: ChartSeries[];
}

const GROUP_ORDER = ["jpeg", "resize", "blur", "combined"] as const;

const GROUP_INFO: Record<(typeof GROUP_ORDER)[number], { title: string; axis: string }> = {
  jpeg: { title: "JPEG compression", axis: "JPEG quality (harsher to the right)" },
  resize: { title: "Resizing", axis: "Scale (harsher to the right)" },
  blur: { title: "Gaussian blur", axis: "Sigma (harsher to the right)" },
  combined: { title: "Chained attacks", axis: "Attacks, applied left to right" },
};

const value = (a: ExperimentAggregate, metric: Metric) =>
  metric === "success" ? a.successRate : a.meanBer;

/**
 * One chart per attack group that has data: x runs from the baseline to the harshest setting, y is the
 * success rate or mean BER of every method. Built from the API's aggregates.
 */
export function chartModels(result: ExperimentResult, metric: Metric): ChartModel[] {
  const series = listSeries(result);
  const hasBaseline = result.aggregates.some((a) => a.attack === "none");
  const sceneByLabel = new Map<string, Scenario>(result.variants.map((v) => [v.label, v.scenario]));
  const models: ChartModel[] = [];

  for (const group of GROUP_ORDER) {
    const rows = result.aggregates.filter((a) => a.attack === group);
    if (rows.length === 0) continue;

    let columns: ChartColumn[];
    let columnOf: (a: ExperimentAggregate) => string;
    if (group === "combined") {
      const labels = [...new Set(rows.map((a) => a.label))];
      columns = labels.map((label) => {
        const scenario = sceneByLabel.get(label);
        return {
          key: label,
          label: scenario ? shortScenario(scenario) : label,
          title: scenario ? describeScenario(scenario) : label,
        };
      });
      columnOf = (a) => a.label;
    } else {
      const strengths = [...new Set(rows.map((a) => a.strength ?? 0))].sort((a, b) =>
        group === "blur" ? a - b : b - a,
      );
      columns = strengths.map((s) => ({
        key: String(s),
        label: group === "jpeg" ? `q${s}` : group === "resize" ? `×${s}` : `σ${s}`,
        title: group === "jpeg" ? `JPEG q${s}` : group === "resize" ? `Resize ×${s}` : `Blur σ${s}`,
      }));
      columnOf = (a) => String(a.strength ?? 0);
    }
    if (hasBaseline && group !== "combined") {
      columns.unshift({ key: "none", label: "none", title: "No attack" });
    }

    models.push({
      group,
      title: GROUP_INFO[group].title,
      axisLabel: GROUP_INFO[group].axis,
      connect: group !== "combined",
      columns,
      series: series.map((s) => ({
        ...s,
        values: columns.map((column) => {
          const match =
            column.key === "none" && group !== "combined"
              ? result.aggregates.find(
                  (a) => a.attack === "none" && seriesId(a.method, a.ecc) === s.id,
                )
              : rows.find((a) => seriesId(a.method, a.ecc) === s.id && columnOf(a) === column.key);
          return match ? value(match, metric) : null;
        }),
      })),
    });
  }
  return models;
}

export interface VariantRow {
  key: string;
  series: Series;
  method: StegoMethod;
  ecc: Ecc;
  scenario: Scenario;
  attack: string;
  success: boolean;
  ber: number;
  channelBer: number | null;
  psnr: number | null;
  ssim: number;
  timeMs: number;
  imageId: string | null;
}

/** Table rows grouped by method, each method's runs in the order the scenarios were given. */
export function variantRows(result: ExperimentResult): VariantRow[] {
  const series = listSeries(result);
  const byId = new Map(series.map((s) => [s.id, s]));
  return result.variants
    .map((v, i) => ({ v, i, s: byId.get(seriesId(v.method, v.ecc)) }))
    .filter((r): r is { v: ExperimentVariant; i: number; s: Series } => r.s !== undefined)
    .sort((a, b) => a.s.index - b.s.index || a.i - b.i)
    .map(({ v, i, s }) => ({
      key: `${s.id}#${i}`,
      series: s,
      method: v.method,
      ecc: v.ecc,
      scenario: v.scenario,
      attack: describeScenario(v.scenario),
      success: v.success,
      ber: v.ber,
      channelBer: v.channelBer,
      psnr: v.psnr,
      ssim: v.ssim,
      timeMs: v.timeMs,
      imageId: v.imageId,
    }));
}

export interface MethodScore {
  series: Series;
  capacityBytes: number;
  stegoPsnr: number | null;
  stegoSsim: number;
  encodeMs: number;
  /** Attacked runs (baseline excluded) read back intact, out of all attacked runs. */
  survived: number;
  attacked: number;
  /** Whether the message came back without any attack. */
  baselineOk: boolean | null;
  /** Mean BER over the attacked runs; null without any. */
  meanBer: number | null;
}

export function methodScores(result: ExperimentResult): MethodScore[] {
  return result.methods.map((m, index) => {
    const id = seriesId(m.method, m.ecc);
    const runs = result.variants.filter((v) => seriesId(v.method, v.ecc) === id);
    const attacked = runs.filter((v) => v.scenario.length > 0);
    const baseline = runs.find((v) => v.scenario.length === 0);
    return {
      series: { id, label: seriesLabel(m.method, m.ecc), index },
      capacityBytes: m.capacityBytes,
      stegoPsnr: m.stegoPsnr,
      stegoSsim: m.stegoSsim,
      encodeMs: m.encodeMs,
      survived: attacked.filter((v) => v.success).length,
      attacked: attacked.length,
      baselineOk: baseline ? baseline.success : null,
      meanBer:
        attacked.length === 0 ? null : attacked.reduce((s, v) => s + v.ber, 0) / attacked.length,
    };
  });
}

export interface GalleryItem {
  key: string;
  attack: string;
  scenario: Scenario;
  imageId: string | null;
  /** Runs this image belongs to: one, except in layered mode where every layer shares it. */
  rows: VariantRow[];
}

/** The attacked images to preview, each once, in scenario order within each method. */
export function galleryItems(result: ExperimentResult): GalleryItem[] {
  const items: GalleryItem[] = [];
  const byImage = new Map<string, GalleryItem>();
  for (const row of variantRows(result)) {
    const existing = row.imageId ? byImage.get(row.imageId) : undefined;
    if (existing) {
      existing.rows.push(row);
      continue;
    }
    const item: GalleryItem = {
      key: row.imageId ?? row.key,
      attack: row.attack,
      scenario: row.scenario,
      imageId: row.imageId,
      rows: [row],
    };
    if (row.imageId) byImage.set(row.imageId, item);
    items.push(item);
  }
  return items;
}

/** The presigned image of a run, or null when it was never stored or has expired. */
export function variantImage(
  experiment: Pick<Experiment, "variantImages">,
  imageId: string | null,
): ImageDetail | null {
  return imageId ? (experiment.variantImages[imageId] ?? null) : null;
}

export const formatPercent = (ratio: number): string => {
  if (ratio === 0) return "0%";
  const pct = ratio * 100;
  return `${pct < 1 ? pct.toFixed(2) : pct.toFixed(1)}%`;
};
export const formatBer = formatPercent;
export const formatPsnr = (psnr: number | null): string =>
  psnr === null ? "∞" : `${psnr.toFixed(2)} dB`;
export const formatSsim = (ssim: number): string => ssim.toFixed(4);
export const formatMs = (ms: number): string =>
  ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(2)} s`;

/**
 * The largest y of a chart: BER charts stop at the next 10 % above the data, never below 50 %, and
 * above 60 % at an even tenth so the 20 % gridlines land on it.
 */
export function yMax(metric: Metric, model: ChartModel): number {
  if (metric === "success") return 1;
  const top = Math.max(
    0,
    ...model.series.flatMap((s) => s.values.filter((v): v is number => v !== null)),
  );
  const tenths = Math.max(5, Math.ceil(top * 10 - 1e-9));
  return Math.min(10, tenths > 6 && tenths % 2 === 1 ? tenths + 1 : tenths) / 10;
}

/** Gridline values from 0 to `max`: quarters for the success rate, tenths or fifths for BER. */
export function yTicks(metric: Metric, max: number): number[] {
  const step = metric === "success" ? 0.25 : max <= 0.6 ? 0.1 : 0.2;
  const count = Math.round(max / step);
  return Array.from({ length: count + 1 }, (_, i) => Number((i * step).toFixed(2)));
}
