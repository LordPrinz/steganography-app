/** Where the API fails open while Redis is down (ADR 0003). */
export type DegradationKind = "denylist" | "revoked-before" | "rate-limit";

export interface DegradationLog {
  /** Warns that `kind` failed open; at most once per window per kind. Carries no user data. */
  report(kind: DegradationKind): void;
}

export const DEGRADATION_LOG_INTERVAL_MS = 60_000;

export function createDegradationLog({
  now = Date.now,
  warn = (line: string) => console.warn(line),
  intervalMs = DEGRADATION_LOG_INTERVAL_MS,
}: {
  now?: () => number;
  warn?: (line: string) => void;
  intervalMs?: number;
} = {}): DegradationLog {
  const last = new Map<DegradationKind, { at: number; suppressed: number }>();
  return {
    report(kind) {
      const t = now();
      const seen = last.get(kind);
      if (seen && t - seen.at < intervalMs) {
        seen.suppressed++;
        return;
      }
      last.set(kind, { at: t, suppressed: 0 });
      warn(
        JSON.stringify({
          level: "warn",
          event: "auth_fail_open",
          kind,
          suppressed: seen?.suppressed ?? 0,
        }),
      );
    },
  };
}

/** Shared by the whole process, so one outage gives one line per kind a minute, not one per request. */
export const degradationLog = createDegradationLog();
