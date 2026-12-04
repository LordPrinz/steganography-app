"use client";

import {
  type JobStatus,
  type OperationListItem,
  OperationPage,
  type OperationType,
  StegoMethod,
} from "@stego/contracts";
import { useInfiniteQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { ArrowUpRight, History, ImageIcon, Loader2, Trash2 } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useId } from "react";
import { Alert } from "@/components/ui/alert.tsx";
import { Badge } from "@/components/ui/badge.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Card } from "@/components/ui/card.tsx";
import { Label } from "@/components/ui/label.tsx";
import { NativeSelect } from "@/components/ui/native-select.tsx";
import { Skeleton } from "@/components/ui/skeleton.tsx";
import { useConfirmFocus } from "@/hooks/use-confirm-focus.ts";
import { apiDelete, apiGet } from "@/lib/api.ts";
import { formatDateTime } from "@/lib/format.ts";
import {
  type HistoryFilters,
  historyPath,
  OPERATIONS_PATH,
  readFilters,
} from "@/lib/history-filters.ts";
import { METHOD_INFO } from "@/lib/methods.ts";
import { jobErrorMessage, requestErrorMessage } from "@/lib/operation-errors.ts";
import { formatParams, formatResult } from "@/lib/operation-format.ts";

/** How often the list refreshes while one of its entries is queued or running. */
const ACTIVE_REFRESH_MS = 3_000;

const isActive = (op: OperationListItem) => op.status === "queued" || op.status === "running";

export function HistoryView() {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const filters = readFilters(searchParams);
  const filtered = Boolean(filters.type || filters.method || filters.status);

  const history = useInfiniteQuery({
    queryKey: [OPERATIONS_PATH, "history", filters],
    queryFn: ({ pageParam }) => apiGet(historyPath(filters, pageParam), OperationPage),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.nextCursor,
    refetchInterval: (query) =>
      query.state.data?.pages.some((p) => p.operations.some(isActive)) ? ACTIVE_REFRESH_MS : false,
  });

  function setFilter(key: keyof HistoryFilters, value: string) {
    const next = new URLSearchParams(searchParams);
    if (value) next.set(key, value);
    else next.delete(key);
    const query = next.toString();
    router.replace(query ? `${pathname}?${query}` : pathname, { scroll: false });
  }

  const all = history.data?.pages.flatMap((p) => p.operations) ?? [];

  const status = history.isPending
    ? "Loading history…"
    : history.isError
      ? ""
      : `${all.length} ${all.length === 1 ? "entry" : "entries"} loaded${history.hasNextPage ? ", more available" : ""}.`;

  return (
    <div className="flex flex-col gap-4">
      <Filters filters={filters} onChange={setFilter} />
      <p role="status" aria-live="polite" className="sr-only">
        {status}
      </p>
      {history.isPending ? (
        <div aria-busy="true" className="flex flex-col gap-3">
          {Array.from({ length: 4 }, (_, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: static placeholders.
            <Skeleton key={i} className="h-28 w-full rounded-xl" />
          ))}
        </div>
      ) : history.isError ? (
        <Alert variant="destructive" role="alert">
          {requestErrorMessage(history.error)}
        </Alert>
      ) : all.length === 0 ? (
        <EmptyHistory filtered={filtered} onClear={() => router.replace(pathname)} />
      ) : (
        <>
          <ul aria-busy={history.isFetchingNextPage} className="flex flex-col gap-3">
            {all.map((op) => (
              <HistoryRow key={op.id} operation={op} />
            ))}
          </ul>
          {history.hasNextPage && (
            <Button
              variant="outline"
              className="self-center"
              disabled={history.isFetchingNextPage}
              onClick={() => history.fetchNextPage()}
            >
              {history.isFetchingNextPage && <Loader2 className="animate-spin" />}
              Load more
            </Button>
          )}
        </>
      )}
    </div>
  );
}

function Filters({
  filters,
  onChange,
}: {
  filters: HistoryFilters;
  onChange: (key: keyof HistoryFilters, value: string) => void;
}) {
  const id = useId();
  return (
    <div className="grid gap-3 sm:grid-cols-3">
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={`${id}-type`}>Type</Label>
        <NativeSelect
          id={`${id}-type`}
          value={filters.type ?? ""}
          onChange={(e) => onChange("type", e.target.value)}
        >
          <option value="">All types</option>
          <option value="encode">Encode</option>
          <option value="decode">Decode</option>
          <option value="experiment">Experiment</option>
        </NativeSelect>
      </div>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={`${id}-method`}>Method</Label>
        <NativeSelect
          id={`${id}-method`}
          value={filters.method ?? ""}
          onChange={(e) => onChange("method", e.target.value)}
        >
          <option value="">All methods</option>
          {StegoMethod.options.map((m) => (
            <option key={m} value={m}>
              {METHOD_INFO[m].label}
            </option>
          ))}
          <option value="auto">Auto (decode)</option>
        </NativeSelect>
      </div>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={`${id}-status`}>Status</Label>
        <NativeSelect
          id={`${id}-status`}
          value={filters.status ?? ""}
          onChange={(e) => onChange("status", e.target.value)}
        >
          <option value="">All statuses</option>
          <option value="queued">Queued</option>
          <option value="running">Running</option>
          <option value="succeeded">Succeeded</option>
          <option value="failed">Failed</option>
        </NativeSelect>
      </div>
    </div>
  );
}

function EmptyHistory({ filtered, onClear }: { filtered: boolean; onClear: () => void }) {
  return (
    <Card className="flex flex-col items-center gap-3 px-6 py-12 text-center">
      <History className="size-8 text-muted-foreground" />
      <div className="flex flex-col gap-1">
        <p className="font-medium">
          {filtered ? "Nothing matches these filters" : "No history yet"}
        </p>
        <p className="text-sm text-muted-foreground">
          {filtered
            ? "Try other filters, or clear them to see everything."
            : "Encodes, decodes and lab runs appear here once you start one."}
        </p>
      </div>
      {filtered ? (
        <Button variant="outline" onClick={onClear}>
          Clear filters
        </Button>
      ) : (
        <Button asChild>
          <Link href="/encode">Hide a message</Link>
        </Button>
      )}
    </Card>
  );
}

const STATUS_BADGE: Record<
  JobStatus,
  { label: string; variant: "default" | "secondary" | "destructive" | "outline" }
> = {
  queued: { label: "Queued", variant: "outline" },
  running: { label: "Running", variant: "secondary" },
  succeeded: { label: "Succeeded", variant: "default" },
  failed: { label: "Failed", variant: "destructive" },
};

const TYPE_LABEL: Record<OperationType, string> = {
  encode: "Encode",
  decode: "Decode",
  experiment: "Experiment",
};

/** Where an entry's own view lives; experiments have none yet. */
function operationHref(op: OperationListItem): string | null {
  if (op.type === "encode") return `/encode?operation=${op.id}`;
  if (op.type === "decode") return `/decode?operation=${op.id}`;
  return null;
}

function HistoryRow({ operation: op }: { operation: OperationListItem }) {
  const queryClient = useQueryClient();
  const { confirming, toggle, confirmRef, triggerRef } = useConfirmFocus();
  const remove = useMutation({
    mutationFn: () => apiDelete(`${OPERATIONS_PATH}/${op.id}`),
    onSuccess: () =>
      queryClient.invalidateQueries({
        predicate: (q) => q.queryKey[0] === OPERATIONS_PATH,
      }),
  });

  const params = formatParams(op);
  const result = formatResult(op);
  const href = operationHref(op);
  const status = STATUS_BADGE[op.status];
  const entry = `${TYPE_LABEL[op.type].toLowerCase()} entry from ${formatDateTime(op.createdAt)}`;

  return (
    <li className="flex flex-col gap-3 rounded-xl border bg-card p-4 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium">{TYPE_LABEL[op.type]}</span>
        <Badge variant="outline">
          {op.method === "auto" ? "Auto" : METHOD_INFO[op.method].label}
        </Badge>
        <Badge variant={status.variant}>
          {isActive(op) && <Loader2 className="animate-spin" />}
          {status.label}
        </Badge>
        <span className="ml-auto text-xs text-muted-foreground">
          {formatDateTime(op.createdAt)}
        </span>
      </div>

      {params.length > 0 && (
        <ul className="flex flex-wrap gap-1.5">
          {params.map((p) => (
            <li key={p} className="rounded-md bg-muted px-2 py-0.5 font-mono text-xs">
              {p}
            </li>
          ))}
        </ul>
      )}

      {op.status === "failed" ? (
        <p className="text-destructive">{jobErrorMessage(op.error, op.failedLayer)}</p>
      ) : (
        result && <p className="text-muted-foreground tabular-nums">{result}</p>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <ImageLink label="Source" id={op.sourceImageId} />
        {(op.type === "encode" || op.resultImageId) && (
          <ImageLink
            label="Result"
            id={op.resultImageId}
            pending={op.type === "encode" && op.status !== "succeeded" && op.status !== "failed"}
          />
        )}
        {href && (
          <Button asChild size="xs" variant="ghost">
            <Link href={href}>
              Details
              <ArrowUpRight />
            </Link>
          </Button>
        )}
        <div className="ml-auto flex items-center gap-1">
          {confirming ? (
            <>
              <Button
                ref={confirmRef}
                size="xs"
                variant="destructive"
                aria-label={`Confirm delete ${entry}`}
                disabled={remove.isPending}
                onClick={() => remove.mutate()}
              >
                {remove.isPending && <Loader2 className="animate-spin" />}
                Delete entry
              </Button>
              <Button
                size="xs"
                variant="ghost"
                disabled={remove.isPending}
                onClick={() => {
                  remove.reset();
                  toggle(false);
                }}
              >
                Cancel
              </Button>
            </>
          ) : (
            <Button
              ref={triggerRef}
              size="icon-xs"
              variant="ghost"
              aria-label={`Delete ${entry}`}
              title={isActive(op) ? "Wait for it to finish" : "Delete history entry (keeps images)"}
              disabled={isActive(op)}
              onClick={() => toggle(true)}
            >
              <Trash2 />
            </Button>
          )}
        </div>
      </div>
      {remove.isError && (
        <p role="alert" className="text-xs text-destructive">
          {requestErrorMessage(remove.error)}
        </p>
      )}
    </li>
  );
}

/** Opens the image in the gallery preview; a deleted image is named as such. */
function ImageLink({
  label,
  id,
  pending,
}: {
  label: string;
  id: string | null;
  pending?: boolean;
}) {
  if (!id) {
    return (
      <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
        <ImageIcon className="size-3.5" />
        {label}: {pending ? "not yet" : "deleted"}
      </span>
    );
  }
  return (
    <Button asChild size="xs" variant="outline">
      <Link href={`/gallery?image=${id}`}>
        <ImageIcon />
        {label} image
      </Link>
    </Button>
  );
}
