import { describe, expect, test } from "bun:test";
import { type ExperimentResult, scenarioLabel } from "@stego/contracts";
import {
  chartModels,
  formatBer,
  formatMs,
  formatPsnr,
  galleryItems,
  methodScores,
  variantImage,
  variantRows,
  yMax,
  yTicks,
} from "./lab-results.ts";

const IMG_A = "6f1f3b0e-8f7c-4c53-9a47-0a0c5b8f2d11";
const IMG_B = "7f1f3b0e-8f7c-4c53-9a47-0a0c5b8f2d11";

type Scn = ExperimentResult["variants"][number]["scenario"];
const jpeg = (quality: number): Scn => [{ type: "jpeg", quality }];

function variant(
  method: "lsb" | "dwt-qim",
  scenario: Scn,
  ber: number,
  imageId: string | null = null,
): ExperimentResult["variants"][number] {
  return {
    method,
    ecc: null,
    scenario,
    label: scenarioLabel(scenario),
    success: ber === 0,
    ber,
    channelBer: null,
    psnr: 40,
    ssim: 0.99,
    timeMs: 12,
    imageId,
  };
}

function aggregate(
  method: "lsb" | "dwt-qim",
  attack: "none" | "jpeg" | "combined",
  strength: number | null,
  label: string,
  ber: number,
): ExperimentResult["aggregates"][number] {
  return {
    method,
    ecc: null,
    attack,
    strength,
    label,
    successRate: ber === 0 ? 1 : 0,
    meanBer: ber,
    variants: 1,
  };
}

const result: ExperimentResult = {
  kind: "experiment",
  mode: "A",
  messageBytes: 5,
  methods: [
    { method: "lsb", ecc: null, capacityBytes: 1000, stegoPsnr: 60, stegoSsim: 1, encodeMs: 5 },
    {
      method: "dwt-qim",
      ecc: null,
      capacityBytes: 100,
      stegoPsnr: null,
      stegoSsim: 1,
      encodeMs: 9,
    },
  ],
  // Deliberately out of method order: the rows must be regrouped.
  variants: [
    variant("dwt-qim", [], 0),
    variant("lsb", [], 0),
    variant("lsb", jpeg(90), 0.4, IMG_A),
    variant("dwt-qim", jpeg(90), 0, IMG_B),
    variant("lsb", jpeg(50), 0.5),
    variant("dwt-qim", jpeg(50), 0.1),
  ],
  aggregates: [
    aggregate("lsb", "none", null, "none", 0),
    aggregate("dwt-qim", "none", null, "none", 0),
    aggregate("lsb", "jpeg", 50, "jpeg50", 0.5),
    aggregate("lsb", "jpeg", 90, "jpeg90", 0.4),
    aggregate("dwt-qim", "jpeg", 90, "jpeg90", 0),
    aggregate("dwt-qim", "jpeg", 50, "jpeg50", 0.1),
  ],
};

describe("chartModels", () => {
  test("one chart per attack group present, baseline first, harsher to the right", () => {
    const models = chartModels(result, "ber");
    expect(models).toHaveLength(1);
    const [jpegChart] = models;
    expect(jpegChart?.columns.map((c) => c.label)).toEqual(["none", "q90", "q50"]);
    expect(jpegChart?.series.map((s) => [s.label, s.values])).toEqual([
      ["LSB", [0, 0.4, 0.5]],
      ["DWT", [0, 0, 0.1]],
    ]);
  });

  test("success metric uses the success rate", () => {
    const [chart] = chartModels(result, "success");
    expect(chart?.series[0]?.values).toEqual([1, 0, 0]);
  });

  test("a method without a run in a column gets null", () => {
    const partial: ExperimentResult = {
      ...result,
      aggregates: result.aggregates.filter((a) => !(a.method === "dwt-qim" && a.strength === 50)),
    };
    expect(chartModels(partial, "ber")[0]?.series[1]?.values).toEqual([0, 0, null]);
  });

  test("combined attacks are columns of their own, labelled by the chain", () => {
    const chain: Scn = [
      { type: "resize", scale: 0.5 },
      { type: "jpeg", quality: 75 },
    ];
    const withChain: ExperimentResult = {
      ...result,
      variants: [...result.variants, variant("lsb", chain, 0.3)],
      aggregates: [
        ...result.aggregates,
        aggregate("lsb", "combined", null, "resize0.5+jpeg75", 0.3),
      ],
    };
    const combined = chartModels(withChain, "ber").find((m) => m.group === "combined");
    expect(combined?.columns).toEqual([
      { key: "resize0.5+jpeg75", label: "×0.5→q75", title: "Resize ×0.5 → JPEG q75" },
    ]);
    expect(combined?.series[0]?.values).toEqual([0.3]);
  });
});

test("yMax keeps BER charts at 50 % or more and success at 100 %", () => {
  const [chart] = chartModels(result, "ber");
  if (!chart) throw new Error("no chart");
  expect(yMax("ber", chart)).toBe(0.5);
  expect(yMax("success", chart)).toBe(1);
  const high = { ...chart, series: [{ ...chart.series[0], values: [0.83] }] } as typeof chart;
  expect(yMax("ber", high)).toBe(1);
  expect(yTicks("ber", 0.5)).toEqual([0, 0.1, 0.2, 0.3, 0.4, 0.5]);
  expect(yTicks("ber", 1)).toEqual([0, 0.2, 0.4, 0.6, 0.8, 1]);
  expect(yTicks("success", 1)).toEqual([0, 0.25, 0.5, 0.75, 1]);
});

test("variantRows groups by method and keeps scenario order", () => {
  const rows = variantRows(result);
  expect(
    rows.map((r) => `${r.series.label} ${r.scenario.length === 0 ? "none" : r.attack}`),
  ).toEqual([
    "LSB none",
    "LSB JPEG q90",
    "LSB JPEG q50",
    "DWT none",
    "DWT JPEG q90",
    "DWT JPEG q50",
  ]);
});

test("methodScores counts survived attacked runs and the mean BER", () => {
  const [lsb, dwt] = methodScores(result);
  expect(lsb).toMatchObject({ survived: 0, attacked: 2, baselineOk: true, meanBer: 0.45 });
  expect(dwt).toMatchObject({ survived: 1, attacked: 2, capacityBytes: 100, stegoPsnr: null });
});

describe("galleryItems and variantImage", () => {
  test("an image shared by layers appears once with every row", () => {
    const layered: ExperimentResult = {
      ...result,
      mode: "layered",
      variants: [variant("lsb", jpeg(90), 0, IMG_A), variant("dwt-qim", jpeg(90), 0, IMG_A)],
    };
    const items = galleryItems(layered);
    expect(items).toHaveLength(1);
    expect(items[0]?.rows).toHaveLength(2);
  });

  test("runs without a stored image still get an entry", () => {
    expect(galleryItems(result).filter((i) => i.imageId === null)).toHaveLength(4);
  });

  test("an expired image resolves to null", () => {
    expect(variantImage({ variantImages: {} }, IMG_A)).toBeNull();
    expect(variantImage({ variantImages: {} }, null)).toBeNull();
  });
});

test("formatters", () => {
  expect(formatBer(0)).toBe("0%");
  expect(formatBer(0.5)).toBe("50.0%");
  expect(formatBer(0.004)).toBe("0.40%");
  expect(formatPsnr(null)).toBe("∞");
  expect(formatPsnr(41.234)).toBe("41.23 dB");
  expect(formatMs(12.4)).toBe("12 ms");
  expect(formatMs(1500)).toBe("1.50 s");
});
