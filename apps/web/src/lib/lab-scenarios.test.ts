import { describe, expect, test } from "bun:test";
import { DEFAULT_SCENARIOS, scenarioLabel } from "@stego/contracts";
import {
  buildExperimentRequest,
  buildScenarios,
  defaultDraft,
  describeScenario,
  draftFromScenarios,
  emptyDraft,
  imageRefusal,
  modeACapacity,
  newChain,
  newStep,
  parseNumberList,
  shortScenario,
  variantCount,
} from "./lab-scenarios.ts";
import { defaultSelection } from "./methods.ts";

const labels = (draft: ReturnType<typeof emptyDraft>) =>
  buildScenarios(draft).scenarios.map(scenarioLabel);

describe("parseNumberList", () => {
  test("splits on commas, semicolons and spaces", () => {
    expect(parseNumberList("90, 75;50  0.5")).toEqual({ values: [90, 75, 50, 0.5], invalid: [] });
  });
  test("reports tokens that are not numbers", () => {
    expect(parseNumberList("90, abc, 5x")).toEqual({ values: [90], invalid: ["abc", "5x"] });
  });
  test("rejects hex, exponent, signed and infinite forms", () => {
    expect(parseNumberList("0x10 1e1 -5 +5 Infinity 5.")).toEqual({
      values: [5],
      invalid: ["0x10", "1e1", "-5", "+5", "Infinity"],
    });
    expect(parseNumberList(".5 0.5")).toEqual({ values: [0.5, 0.5], invalid: [] });
  });
  test("empty text is an empty list", () => {
    expect(parseNumberList("  ")).toEqual({ values: [], invalid: [] });
  });
});

describe("buildScenarios", () => {
  test("single attacks, the baseline and a chain, in that order", () => {
    const draft = {
      ...emptyDraft(),
      jpeg: "75, 50",
      blur: "1",
      chains: [newChain([newStep("resize", "0.5"), newStep("jpeg", "75")])],
    };
    expect(labels(draft)).toEqual(["none", "jpeg75", "jpeg50", "blur1", "resize0.5+jpeg75"]);
  });

  test("duplicates are dropped", () => {
    expect(labels({ ...emptyDraft(), baseline: false, jpeg: "75, 75" })).toEqual(["jpeg75"]);
  });

  test("out-of-range values are reported once per attack", () => {
    const { errors } = buildScenarios({
      ...emptyDraft(),
      jpeg: "0, 101, 75",
      resize: "2",
      blur: "0",
    });
    expect(errors).toEqual([
      "JPEG quality must be a whole number from 1 to 100",
      "Resize scale must be from 0.1 to 1",
      "Blur sigma must be above 0 and at most 10",
    ]);
  });

  test("a fractional JPEG quality is refused", () => {
    expect(buildScenarios({ ...emptyDraft(), jpeg: "75.5" }).errors).toHaveLength(1);
  });

  test("garbage text is named", () => {
    expect(buildScenarios({ ...emptyDraft(), blur: "x" }).errors[0]).toBe(
      "Blur: “x” is not a number",
    );
  });

  test("a chain step without a value points at its position", () => {
    const draft = {
      ...emptyDraft(),
      chains: [newChain([newStep("jpeg", "75"), newStep("blur", "")])],
    };
    expect(buildScenarios(draft).errors).toEqual(["Chain 1, step 2: enter a sigma"]);
  });

  test("nothing chosen is an error", () => {
    expect(buildScenarios({ ...emptyDraft(), baseline: false }).errors).toEqual([
      "Choose the baseline or at least one attack",
    ]);
  });

  test("more than 16 scenarios are refused", () => {
    const jpeg = Array.from({ length: 17 }, (_, i) => i + 1).join(",");
    const { errors } = buildScenarios({ ...emptyDraft(), baseline: false, jpeg });
    expect(errors[0]).toContain("At most 16 scenarios");
  });

  test("more than 48 chained attacks are refused", () => {
    const steps = () => Array.from({ length: 8 }, (_, i) => newStep("jpeg", String(10 + i)));
    const chains = [0, 1, 2, 3, 4, 5, 6].map((c) =>
      newChain(steps().map((s, i) => ({ ...s, value: String(10 + c * 8 + i) }))),
    );
    const { errors } = buildScenarios({ ...emptyDraft(), baseline: false, chains });
    expect(errors.some((e) => e.includes("At most 48 attacks"))).toBe(true);
  });
});

test("the default scenarios survive a round trip through the builder", () => {
  const built = buildScenarios(defaultDraft());
  expect(built.errors).toEqual([]);
  expect(new Set(built.scenarios.map(scenarioLabel))).toEqual(
    new Set(DEFAULT_SCENARIOS.map(scenarioLabel)),
  );
});

test("draftFromScenarios sorts singles and chains", () => {
  const draft = draftFromScenarios([
    [],
    [{ type: "jpeg", quality: 50 }],
    [
      { type: "blur", sigma: 1 },
      { type: "jpeg", quality: 75 },
    ],
  ]);
  expect(draft).toMatchObject({ baseline: true, jpeg: "50", resize: "", blur: "" });
  expect(draft.chains).toHaveLength(1);
});

describe("buildExperimentRequest", () => {
  const imageId = "6f1f3b0e-8f7c-4c53-9a47-0a0c5b8f2d11";

  test("mode A sends only the image and the message", () => {
    expect(buildExperimentRequest({ mode: "A", imageId, message: "hi" })).toEqual({
      ok: true,
      request: { mode: "A", imageId, message: "hi" },
      variants: 33,
    });
  });

  test("mode B maps the method and scenarios", () => {
    const built = buildExperimentRequest({
      mode: "B",
      imageId,
      message: "hi",
      method: { ...defaultSelection("dct-koch-zhao"), ecc: { code: "hamming74" } },
      scenarios: { ...emptyDraft(), baseline: false, jpeg: "90, 50" },
    });
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    expect(built.variants).toBe(2);
    expect(built.request).toMatchObject({
      mode: "B",
      method: { id: "dct-koch-zhao", ecc: { code: "hamming74" } },
      scenarios: [[{ type: "jpeg", quality: 90 }], [{ type: "jpeg", quality: 50 }]],
    });
  });

  test("an empty message and bad scenarios are both reported", () => {
    const built = buildExperimentRequest({
      mode: "B",
      imageId,
      message: "",
      method: defaultSelection("lsb"),
      scenarios: { ...emptyDraft(), baseline: false },
    });
    expect(built).toEqual({
      ok: false,
      errors: ["Enter the message to hide", "Choose the baseline or at least one attack"],
    });
  });

  test("invalid method parameters are reported", () => {
    const built = buildExperimentRequest({
      mode: "B",
      imageId,
      message: "x",
      method: { id: "lsb", params: { bitsPerChannel: 9 } },
      scenarios: emptyDraft(),
    });
    expect(built.ok).toBe(false);
  });
});

test("variantCount: mode A is every method x every default scenario", () => {
  expect(variantCount("A", 0)).toBe(33);
  expect(variantCount("B", 5)).toBe(5);
});

test("imageRefusal enforces the experiment bounds", () => {
  expect(imageRefusal({ width: 1024, height: 1024 })).toBeNull();
  expect(imageRefusal({ width: 1025, height: 1024 })).toContain("Too large");
  expect(imageRefusal({ width: 10, height: 500 })).toContain("Too small");
});

test("modeACapacity names the method that holds least", () => {
  const { capacity, method } = modeACapacity(64, 64);
  expect(method).not.toBe("lsb");
  expect(capacity).toBeGreaterThanOrEqual(0);
});

test("scenario descriptions", () => {
  const chain = [
    { type: "resize", scale: 0.5 },
    { type: "jpeg", quality: 75 },
  ] as const;
  expect(describeScenario([])).toBe("No attack");
  expect(describeScenario([...chain])).toBe("Resize ×0.5 → JPEG q75");
  expect(shortScenario([...chain])).toBe("×0.5→q75");
});

describe("decimal comma", () => {
  test("a list entry like 0,5 asks for a dot", () => {
    const built = buildScenarios({ ...emptyDraft(), baseline: false, resize: "0,5" });
    expect(built.errors).toEqual(["Resize: use a dot as the decimal separator (0.5, not 0,5)"]);
    expect(built.scenarios).toEqual([]);
  });
  test("a chain step like 0,5 asks for a dot", () => {
    const chain = {
      ...newChain(),
      steps: [{ ...newStep(), type: "resize" as const, value: "0,5" }],
    };
    const built = buildScenarios({ ...emptyDraft(), baseline: false, chains: [chain] });
    expect(built.errors[0]).toContain("use a dot as the decimal separator");
  });
  test("1,5 in a blur or resize list asks for a dot, but spaced lists work", () => {
    for (const type of ["blur", "resize"] as const) {
      const built = buildScenarios({ ...emptyDraft(), baseline: false, [type]: "1,5" });
      expect(built.errors[0]).toContain("use a dot as the decimal separator");
    }
    expect(buildScenarios({ ...emptyDraft(), baseline: false, blur: "1, 2" }).errors).toEqual([]);
  });
  test("a chain step like 1e1 or 0x10 is not accepted as a number", () => {
    for (const value of ["1e1", "0x10"]) {
      const chain = { ...newChain(), steps: [{ ...newStep(), type: "blur" as const, value }] };
      const built = buildScenarios({ ...emptyDraft(), baseline: false, chains: [chain] });
      expect(built.scenarios).toEqual([]);
      expect(built.errors.length).toBeGreaterThan(0);
    }
  });
  test("ordinary comma lists still work", () => {
    expect(buildScenarios({ ...emptyDraft(), baseline: false, jpeg: "90,75" }).errors).toEqual([]);
  });
});
