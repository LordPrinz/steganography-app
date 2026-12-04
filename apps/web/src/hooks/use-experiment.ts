"use client";

import { Experiment } from "@stego/contracts";
import { useQuery } from "@tanstack/react-query";
import { POLL_INTERVAL_MS } from "@/hooks/use-operation.ts";
import { ApiRequestError, apiGet } from "@/lib/api.ts";

export function isExperimentFinished(experiment: Experiment | undefined): boolean {
  return experiment?.status === "succeeded" || experiment?.status === "failed";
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
    refetchInterval: (query) => (isExperimentFinished(query.state.data) ? false : POLL_INTERVAL_MS),
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: false,
    gcTime: 0,
    // A missing experiment will not appear by asking again.
    retry: (count, error) =>
      !(error instanceof ApiRequestError && error.status === 404) && count < 2,
  });
}
