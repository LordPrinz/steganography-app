import {
  DecodeParams,
  EncodeParams,
  ExperimentParams,
  type MethodSelection,
  type OperationListItem,
} from "@stego/contracts";
import { METHOD_INFO } from "@/lib/methods.ts";

/** One method with its parameters, e.g. "DWT · LL, level 2, step 32 · Hamming (7,4)". */
export function formatSelection(selection: MethodSelection): string {
  const parts = [METHOD_INFO[selection.id].short];
  switch (selection.id) {
    case "lsb":
      parts.push(`${selection.params.bitsPerChannel} bit/channel`);
      break;
    case "dct-koch-zhao":
      parts.push(`strength ${selection.params.strength}`);
      break;
    case "dwt-qim":
      parts.push(
        `${selection.params.band}, level ${selection.params.level}, step ${selection.params.step}`,
      );
      break;
  }
  if (selection.ecc?.code === "hamming74") parts.push("Hamming (7,4)");
  if (selection.ecc?.code === "repetition") parts.push(`repetition ×${selection.ecc.factor}`);
  return parts.join(" · ");
}

/**
 * The settings of a history entry, one line each. Parameters are stored as sent, so anything that no
 * longer parses is left out rather than shown wrong.
 */
export function formatParams(operation: Pick<OperationListItem, "type" | "params">): string[] {
  switch (operation.type) {
    case "encode": {
      const parsed = EncodeParams.safeParse(operation.params);
      return parsed.success ? parsed.data.layers.map(formatSelection) : [];
    }
    case "decode": {
      const parsed = DecodeParams.safeParse(operation.params);
      if (!parsed.success) return [];
      const { method } = parsed.data;
      if (method === "auto") return ["Auto: every method with defaults"];
      return (Array.isArray(method) ? method : [method]).map(formatSelection);
    }
    case "experiment": {
      const parsed = ExperimentParams.safeParse(operation.params);
      if (!parsed.success) return [];
      const { mode, methods, scenarios } = parsed.data;
      return [
        `Mode ${mode}`,
        ...methods.map(formatSelection),
        `${scenarios.length} scenario${scenarios.length === 1 ? "" : "s"}`,
      ];
    }
  }
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** A one-line outcome of a finished entry, or null when it has no result. */
export function formatResult(operation: Pick<OperationListItem, "result">): string | null {
  const result = operation.result;
  if (!result) return null;
  switch (result.kind) {
    case "encode": {
      const bytes = result.layers.reduce((sum, l) => sum + l.messageBytes, 0);
      const psnr = result.psnr === null ? "PSNR ∞" : `PSNR ${result.psnr.toFixed(1)} dB`;
      const ssim = result.ssim === null ? null : `SSIM ${result.ssim.toFixed(4)}`;
      return [psnr, ssim, `${bytes} B in ${plural(result.layers.length, "layer")}`]
        .filter(Boolean)
        .join(" · ");
    }
    case "decode": {
      const found =
        result.found.length > 0 ? result.found : result.detected ? [result.detected] : [];
      return found.length === 0
        ? `No message (${plural(result.attempts.length, "method")} tried)`
        : `Found: ${found.map((m) => METHOD_INFO[m].short).join(", ")}`;
    }
    case "experiment":
      return `${plural(result.methods.length, "method")} · ${result.messageBytes} B message`;
  }
}
