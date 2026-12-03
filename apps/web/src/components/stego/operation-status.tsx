"use client";

import type { Operation } from "@stego/contracts";
import { JobProgress } from "@/components/stego/job-progress.tsx";
import { Alert } from "@/components/ui/alert.tsx";
import { jobErrorMessage, requestErrorMessage } from "@/lib/operation-errors.ts";

/** Progress of a polled operation, and why it failed if it did. */
export function OperationStatus({
  operation,
  error,
}: {
  operation: Operation | undefined;
  error: unknown;
}) {
  if (!operation) {
    return error ? (
      <Alert variant="destructive" role="alert">
        {requestErrorMessage(error)}
      </Alert>
    ) : (
      <JobProgress status="submitting" />
    );
  }
  return (
    <div className="flex flex-col gap-3">
      <JobProgress status={operation.status} />
      {operation.status === "failed" && (
        <Alert variant="destructive" role="alert">
          {jobErrorMessage(operation.error, operation.failedLayer)}
        </Alert>
      )}
      {error !== null && operation.status !== "failed" && (
        <p className="text-xs text-muted-foreground">
          Lost contact with the server ({requestErrorMessage(error)}); still retrying.
        </p>
      )}
    </div>
  );
}
