"use client";

import { Operation } from "@stego/contracts";
import { useQuery } from "@tanstack/react-query";
import { apiGet } from "@/lib/api.ts";

/** How often a queued or running operation is polled. */
export const POLL_INTERVAL_MS = 1_000;

export function isFinished(operation: Operation | undefined): boolean {
  return operation?.status === "succeeded" || operation?.status === "failed";
}

/**
 * One operation, polled until it succeeds or fails. Never cached between visits: the response holds
 * presigned URLs and, for a decode, the revealed message.
 */
export function useOperation(id: string | null) {
  return useQuery({
    queryKey: ["operation", id],
    queryFn: () => apiGet(`/api/v1/operations/${id}`, Operation),
    enabled: id !== null,
    refetchInterval: (query) => (isFinished(query.state.data) ? false : POLL_INTERVAL_MS),
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: false,
    gcTime: 0,
  });
}
