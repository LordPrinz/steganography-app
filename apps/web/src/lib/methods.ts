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
