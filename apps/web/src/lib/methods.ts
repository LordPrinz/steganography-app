import { MethodSelection, type StegoMethod } from "@stego/contracts";

export const METHOD_INFO: Record<
  StegoMethod,
  { label: string; short: string; description: string }
> = {
  lsb: {
    label: "LSB",
    short: "LSB",
    description: "Least significant bits of R, G and B. Largest capacity, fragile.",
  },
  "dct-koch-zhao": {
    label: "DCT (Koch–Zhao)",
    short: "DCT",
    description: "One bit per 8 × 8 block in a pair of DCT coefficients. Survives mild JPEG.",
  },
  "dwt-qim": {
    label: "DWT (QIM)",
    short: "DWT",
    description: "Quantised Haar wavelet coefficients. Survives blur and resizing best.",
  },
};

export const METHOD_IDS = Object.keys(METHOD_INFO) as StegoMethod[];

/** A method with its default parameters and no error correction. */
export function defaultSelection(id: StegoMethod): MethodSelection {
  return MethodSelection.parse({ id });
}

/** Why `selection` would be refused, or null when it is valid. */
export function selectionError(selection: MethodSelection): string | null {
  const parsed = MethodSelection.safeParse(selection);
  return parsed.success ? null : (parsed.error.issues[0]?.message ?? "Invalid parameters");
}

type Ecc = MethodSelection["ecc"];

export const ECC_OPTIONS = [
  "none",
  "hamming74",
  "repetition-3",
  "repetition-5",
  "repetition-7",
] as const;
export type EccOption = (typeof ECC_OPTIONS)[number];

export const ECC_LABEL: Record<EccOption, string> = {
  none: "None",
  hamming74: "Hamming (7,4) — rate 4/7",
  "repetition-3": "Repetition ×3",
  "repetition-5": "Repetition ×5",
  "repetition-7": "Repetition ×7",
};

export function eccOption(ecc: Ecc): EccOption {
  if (!ecc) return "none";
  if (ecc.code === "hamming74") return "hamming74";
  const option = `repetition-${ecc.factor}`;
  return (ECC_OPTIONS as readonly string[]).includes(option) ? (option as EccOption) : "none";
}

export function eccFromOption(option: EccOption): Ecc {
  if (option === "none") return undefined;
  if (option === "hamming74") return { code: "hamming74" };
  return { code: "repetition", factor: Number(option.split("-")[1]) };
}

/** Another method with its default parameters; the error-correcting code applies to every method, so it stays. */
export function switchMethod(current: MethodSelection, id: StegoMethod): MethodSelection {
  const next = defaultSelection(id);
  return current.ecc ? { ...next, ecc: current.ecc } : next;
}
