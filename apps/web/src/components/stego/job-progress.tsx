import type { JobStatus } from "@stego/contracts";
import { Check, CircleX, Loader2 } from "lucide-react";
import { cn } from "@/lib/utils.ts";

const STEPS = [
  { key: "submitted", label: "Submitted" },
  { key: "queued", label: "Queued" },
  { key: "running", label: "Running" },
  { key: "done", label: "Done" },
] as const;

function reached(status: JobStatus | "submitting"): number {
  switch (status) {
    case "submitting":
      return 0;
    case "queued":
      return 1;
    case "running":
      return 2;
    case "succeeded":
    case "failed":
      return 3;
  }
}

/** Where a job is, from the polled operation status. */
export function JobProgress({ status }: { status: JobStatus | "submitting" }) {
  const current = reached(status);
  const failed = status === "failed";

  return (
    <ol className="flex items-center gap-2 text-sm" aria-label="Job progress">
      {STEPS.map((step, i) => {
        const done = i < current || (i === current && i === STEPS.length - 1);
        const active = i === current && !done;
        const isFailure = failed && i === STEPS.length - 1;
        return (
          <li key={step.key} className="flex items-center gap-2" aria-current={active || undefined}>
            {i > 0 && (
              <span className={cn("h-px w-6 bg-border sm:w-10", i <= current && "bg-primary")} />
            )}
            <span
              className={cn(
                "flex size-6 items-center justify-center rounded-full border text-xs",
                done && !isFailure && "border-primary bg-primary text-primary-foreground",
                isFailure && "border-destructive bg-destructive text-white",
                active && "border-primary text-primary",
              )}
            >
              {isFailure ? (
                <CircleX className="size-3.5" />
              ) : done ? (
                <Check className="size-3.5" />
              ) : active ? (
                <Loader2 className="size-3.5 animate-spin" />
              ) : (
                i + 1
              )}
            </span>
            <span className={cn(i > current && "text-muted-foreground")}>
              {isFailure ? "Failed" : step.label}
            </span>
          </li>
        );
      })}
    </ol>
  );
}
