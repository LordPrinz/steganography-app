"use client";

import { Experiment } from "@stego/contracts";
import { useQuery } from "@tanstack/react-query";
import { POLL_INTERVAL_MS } from "@/hooks/use-operation.ts";
import { ApiRequestError, apiGet } from "@/lib/api.ts";

export function isExperimentFinished(experiment: Experiment | undefined): boolean {
  return experiment?.status === "succeeded" || experiment?.status === "failed";
}

/** The most failed polls in a row before polling stops for good. */
const MAX_POLL_ERRORS = 5;
const MAX_BACKOFF_MS = 15_000;

/**
 * How long to wait before the next poll, or false to stop: when the experiment is over, when it is gone or
 * not ours (404, 401), or after repeated errors. Other errors back off exponentially.
 */
export function pollDelay(state: {
  data: Experiment | undefined;
  error: unknown;
  errorCount: number;
}): number | false {
  if (isExperimentFinished(state.data)) return false;
  if (state.error === null || state.error === undefined || state.errorCount === 0) {
    return POLL_INTERVAL_MS;
  }
  if (
    state.error instanceof ApiRequestError &&
    (state.error.status === 404 || state.error.status === 401)
  ) {
    return false;
  }
  if (state.errorCount >= MAX_POLL_ERRORS) return false;
  return Math.min(POLL_INTERVAL_MS * 2 ** state.errorCount, MAX_BACKOFF_MS);
}

/**
 * One experiment, polled until it succeeds or fails, then left alone. Never cached between visits: the
 * response carries presigned URLs of the attacked images, which expire.
 */
export function useExperiment(id: string | null) {
  return useQuery({
    queryKey: ["experiment", id],
    queryFn: () => apiGet(`/api/v1/experiments/${id}`, Experiment),
    enabled: id !== null,
    refetchInterval: (query) =>
      pollDelay({
        data: query.state.data,
        error: query.state.error,
        errorCount: query.state.errorUpdateCount,
      }),
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: false,
    gcTime: 0,
    // A missing experiment will not appear by asking again.
    retry: (count, error) =>
      !(error instanceof ApiRequestError && error.status === 404) && count < 2,
  });
}
