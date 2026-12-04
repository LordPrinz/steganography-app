import type { Experiment } from "@stego/contracts";
import { jobErrorMessage } from "@/lib/operation-errors.ts";

export type ProgressView =
  | { kind: "hidden" }
  | { kind: "failed"; message: string }
  | { kind: "active"; label: string; percent: number; value: number; max: number };

/** What the progress area of a running experiment shows; nothing once it succeeded. */
export function progressView(
  experiment: Pick<Experiment, "status" | "progress" | "error" | "failedLayer">,
): ProgressView {
  if (experiment.status === "failed") {
    return { kind: "failed", message: jobErrorMessage(experiment.error, experiment.failedLayer) };
  }
  if (experiment.status === "succeeded") return { kind: "hidden" };

  const progress = experiment.progress;
  const label =
    experiment.status === "queued"
      ? "Waiting for a worker"
      : progress
        ? `Attacking and decoding: ${progress.done} of ${progress.total} runs`
        : "Starting";
  return {
    kind: "active",
    label,
    percent:
      progress && progress.total > 0 ? Math.round((progress.done / progress.total) * 100) : 0,
    value: progress?.done ?? 0,
    max: progress?.total ?? 100,
  };
}
