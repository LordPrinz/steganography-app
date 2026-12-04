import {
  Attack,
  type AttackType,
  DEFAULT_SCENARIOS,
  EXPERIMENT_MAX_PIXELS,
  EXPERIMENT_MIN_SIDE,
  ExperimentRequest,
  MAX_EXPERIMENT_VARIANTS,
  MAX_MODE_B_ATTACK_STEPS,
  MAX_MODE_B_SCENARIOS,
  type MethodSelection,
  type Scenario,
  scenarioLabel,
} from "@stego/contracts";
import { capacityBytes } from "@/lib/capacity.ts";
import { defaultSelection, METHOD_IDS, selectionError } from "@/lib/methods.ts";

/** The most attacks one chain may hold (the contract's `Scenario` cap). */
export const MAX_CHAIN_STEPS = 8;

export const ATTACK_TYPES: readonly AttackType[] = ["jpeg", "resize", "blur"];

export const ATTACK_INFO: Record<
  AttackType,
  { name: string; field: string; hint: string; placeholder: string }
> = {
  jpeg: {
    name: "JPEG",
    field: "quality",
    hint: "Quality 1–100, whole numbers. Lower is harsher.",
    placeholder: "90, 75, 50",
  },
  resize: {
    name: "Resize",
    field: "scale",
    hint: "Scale 0.1–1. The image is scaled back before decoding.",
    placeholder: "0.75, 0.5",
  },
  blur: {
    name: "Blur",
    field: "sigma",
    hint: "Gaussian sigma above 0, up to 10. Higher is blurrier.",
    placeholder: "0.5, 1, 2",
  },
};

const ATTACK_ERROR: Record<AttackType, string> = {
  jpeg: "JPEG quality must be a whole number from 1 to 100",
  resize: "Resize scale must be from 0.1 to 1",
  blur: "Blur sigma must be above 0 and at most 10",
};

/** One attack in the reader's words: "JPEG q75", "Resize ×0.5", "Blur σ1". */
export function describeAttack(attack: Attack): string {
  if (attack.type === "jpeg") return `JPEG q${attack.quality}`;
  if (attack.type === "resize") return `Resize ×${attack.scale}`;
  return `Blur σ${attack.sigma}`;
}

/** A scenario as a chain: "Resize ×0.5 → JPEG q75"; "No attack" for the baseline. */
export function describeScenario(scenario: Scenario): string {
  return scenario.length === 0 ? "No attack" : scenario.map(describeAttack).join(" → ");
}

/** Like `describeScenario`, short enough for an axis tick: "×0.5→q75". */
export function shortScenario(scenario: Scenario): string {
  if (scenario.length === 0) return "none";
  return scenario
    .map((a) =>
      a.type === "jpeg" ? `q${a.quality}` : a.type === "resize" ? `×${a.scale}` : `σ${a.sigma}`,
    )
    .join("→");
}

export interface StepDraft {
  key: number;
  type: AttackType;
  value: string;
}

export interface ChainDraft {
  key: number;
  steps: StepDraft[];
}

/** What the scenario builder holds while the user types; numbers stay text until the build. */
export interface ScenarioDraft {
  baseline: boolean;
  jpeg: string;
  resize: string;
  blur: string;
  chains: ChainDraft[];
}

let nextKey = 0;
export const newKey = () => nextKey++;

export const newStep = (type: AttackType = "jpeg", value = ""): StepDraft => ({
  key: newKey(),
  type,
  value,
});

export const newChain = (
  steps: StepDraft[] = [newStep("resize", "0.5"), newStep("jpeg", "75")],
): ChainDraft => ({
  key: newKey(),
  steps,
});

export function emptyDraft(): ScenarioDraft {
  return { baseline: true, jpeg: "", resize: "", blur: "", chains: [] };
}

const attackValue = (attack: Attack): number =>
  attack.type === "jpeg" ? attack.quality : attack.type === "resize" ? attack.scale : attack.sigma;

/** The builder state that produces `scenarios`: single attacks go to the lists, longer ones to chains. */
export function draftFromScenarios(scenarios: readonly Scenario[]): ScenarioDraft {
  const lists: Record<AttackType, number[]> = { jpeg: [], resize: [], blur: [] };
  const chains: ChainDraft[] = [];
  let baseline = false;
  for (const scenario of scenarios) {
    const [first] = scenario;
    if (!first) baseline = true;
    else if (scenario.length === 1) lists[first.type].push(attackValue(first));
    else chains.push(newChain(scenario.map((a) => newStep(a.type, String(attackValue(a))))));
  }
  return {
    baseline,
    jpeg: lists.jpeg.join(", "),
    resize: lists.resize.join(", "),
    blur: lists.blur.join(", "),
    chains,
  };
}

/** The scenarios "Compare methods" runs, as a draft to start from in "Tune one method". */
export const defaultDraft = (): ScenarioDraft => draftFromScenarios(DEFAULT_SCENARIOS);

const DECIMAL_COMMA_ERROR = "use a dot as the decimal separator (0.5, not 0,5)";
/** "0,5" in a list: a zero is never a valid value, so a comma right after one is a decimal comma. */
const ZERO_DECIMAL_COMMA = /(^|[\s;])0,\d/;
/** Scales and sigmas are fractions, so a comma between two digits ("1,5") is far likelier a decimal comma. */
const ANY_DECIMAL_COMMA = /\d,\d/;
/** Plain decimal numbers only: no hex (0x10), exponents (1e1), signs or Infinity. */
const PLAIN_NUMBER = /^(\d+\.?\d*|\.\d+)$/;

/** Numbers separated by commas, semicolons or spaces. Tokens that are not numbers are returned apart. */
export function parseNumberList(text: string): { values: number[]; invalid: string[] } {
  const values: number[] = [];
  const invalid: string[] = [];
  for (const token of text.split(/[\s,;]+/)) {
    if (token === "") continue;
    if (PLAIN_NUMBER.test(token)) values.push(Number(token));
    else invalid.push(token);
  }
  return { values, invalid };
}

function attackOf(type: AttackType, value: number): Attack | null {
  const key = type === "jpeg" ? "quality" : type === "resize" ? "scale" : "sigma";
  const parsed = Attack.safeParse({ type, [key]: value });
  return parsed.success ? parsed.data : null;
}

export interface BuiltScenarios {
  scenarios: Scenario[];
  errors: string[];
}

/** The draft as contract scenarios (duplicates dropped) with everything that stops it from running. */
export function buildScenarios(draft: ScenarioDraft): BuiltScenarios {
  const errors: string[] = [];
  const scenarios: Scenario[] = [];
  const seen = new Set<string>();
  const add = (scenario: Scenario) => {
    const label = scenarioLabel(scenario);
    if (seen.has(label)) return;
    seen.add(label);
    scenarios.push(scenario);
  };

  if (draft.baseline) add([]);

  for (const type of ATTACK_TYPES) {
    if ((type === "jpeg" ? ZERO_DECIMAL_COMMA : ANY_DECIMAL_COMMA).test(draft[type])) {
      errors.push(`${ATTACK_INFO[type].name}: ${DECIMAL_COMMA_ERROR}`);
      continue;
    }
    const { values, invalid } = parseNumberList(draft[type]);
    if (invalid.length > 0) {
      errors.push(
        `${ATTACK_INFO[type].name}: “${invalid.join("”, “")}” ${invalid.length === 1 ? "is not a number" : "are not numbers"}`,
      );
    }
    let outOfRange = false;
    for (const value of values) {
      const attack = attackOf(type, value);
      if (attack) add([attack]);
      else outOfRange = true;
    }
    if (outOfRange) errors.push(ATTACK_ERROR[type]);
  }

  draft.chains.forEach((chain, c) => {
    const steps: Attack[] = [];
    let ok = true;
    chain.steps.forEach((step, s) => {
      const text = step.value.trim();
      const attack = PLAIN_NUMBER.test(text) ? attackOf(step.type, Number(text)) : null;
      if (attack) steps.push(attack);
      else {
        ok = false;
        errors.push(
          text === ""
            ? `Chain ${c + 1}, step ${s + 1}: enter a ${ATTACK_INFO[step.type].field}`
            : /^\d+,\d+$/.test(text)
              ? `Chain ${c + 1}, step ${s + 1}: ${DECIMAL_COMMA_ERROR}`
              : `Chain ${c + 1}, step ${s + 1}: ${ATTACK_ERROR[step.type].toLowerCase()}`,
        );
      }
    });
    if (ok && steps.length > 0) add(steps);
  });

  if (scenarios.length === 0 && errors.length === 0) {
    errors.push("Choose the baseline or at least one attack");
  }
  if (scenarios.length > MAX_MODE_B_SCENARIOS) {
    errors.push(
      `At most ${MAX_MODE_B_SCENARIOS} scenarios per experiment; you have ${scenarios.length}`,
    );
  }
  const steps = scenarios.reduce((sum, s) => sum + s.length, 0);
  if (steps > MAX_MODE_B_ATTACK_STEPS) {
    errors.push(
      `At most ${MAX_MODE_B_ATTACK_STEPS} attacks across all scenarios; you have ${steps}`,
    );
  }
  return { scenarios, errors };
}

/** Method x scenario runs an experiment would produce. */
export function variantCount(mode: "A" | "B", scenarioCount: number): number {
  return mode === "A" ? METHOD_IDS.length * DEFAULT_SCENARIOS.length : scenarioCount;
}

export type LabInput =
  | { mode: "A"; imageId: string; message: string }
  | {
      mode: "B";
      imageId: string;
      message: string;
      method: MethodSelection;
      scenarios: ScenarioDraft;
    };

export type BuiltRequest =
  | { ok: true; request: ExperimentRequest; variants: number }
  | { ok: false; errors: string[] };

/** The form as the API request, or every reason it cannot be sent yet. */
export function buildExperimentRequest(input: LabInput): BuiltRequest {
  const errors: string[] = [];
  if (input.message.length === 0) errors.push("Enter the message to hide");

  if (input.mode === "A") {
    if (errors.length > 0) return { ok: false, errors };
    return {
      ok: true,
      request: { mode: "A", imageId: input.imageId, message: input.message },
      variants: variantCount("A", 0),
    };
  }

  const methodError = selectionError(input.method);
  if (methodError) errors.push(methodError);
  const built = buildScenarios(input.scenarios);
  errors.push(...built.errors);
  if (errors.length > 0) return { ok: false, errors };

  const request = ExperimentRequest.safeParse({
    mode: "B",
    imageId: input.imageId,
    message: input.message,
    method: input.method,
    scenarios: built.scenarios,
  });
  if (!request.success) {
    return { ok: false, errors: [request.error.issues[0]?.message ?? "The request is not valid"] };
  }
  return { ok: true, request: request.data, variants: built.scenarios.length };
}

/** Why an image cannot go into an experiment, or null: the lab runs many attacks, so size is capped. */
export function imageRefusal(image: { width: number; height: number }): string | null {
  if (Math.min(image.width, image.height) < EXPERIMENT_MIN_SIDE) {
    return `Too small: the shorter side must be at least ${EXPERIMENT_MIN_SIDE} px for SSIM.`;
  }
  if (image.width * image.height > EXPERIMENT_MAX_PIXELS) {
    return `Too large: experiments take at most ${EXPERIMENT_MAX_PIXELS.toLocaleString()} pixels (about 1 megapixel).`;
  }
  return null;
}

/** The method that holds least in "Compare methods", which caps the message every method must fit. */
export function modeACapacity(
  width: number,
  height: number,
): { capacity: number; method: (typeof METHOD_IDS)[number] } {
  let best = {
    capacity: Number.POSITIVE_INFINITY,
    method: METHOD_IDS[0] as (typeof METHOD_IDS)[number],
  };
  for (const id of METHOD_IDS) {
    const capacity = capacityBytes(width, height, defaultSelection(id));
    if (capacity < best.capacity) best = { capacity, method: id };
  }
  return best;
}

export { MAX_EXPERIMENT_VARIANTS };
