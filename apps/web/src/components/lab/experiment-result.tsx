"use client";

import type { Experiment, ExperimentResult } from "@stego/contracts";
import { FlaskConical, Loader2, RotateCcw } from "lucide-react";
import { useId, useMemo, useState } from "react";
import { AttackChart } from "@/components/lab/attack-chart.tsx";
import { MethodSummary } from "@/components/lab/method-summary.tsx";
import { ResultsTable } from "@/components/lab/results-table.tsx";
import { SeriesKey } from "@/components/lab/series-style.tsx";
import { VariantGallery } from "@/components/lab/variant-gallery.tsx";
import { Alert } from "@/components/ui/alert.tsx";
import { Badge } from "@/components/ui/badge.tsx";
import { Button } from "@/components/ui/button.tsx";
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card.tsx";
import { Label } from "@/components/ui/label.tsx";
import { NativeSelect } from "@/components/ui/native-select.tsx";
import { Skeleton } from "@/components/ui/skeleton.tsx";
import { useExperiment } from "@/hooks/use-experiment.ts";
import { ApiRequestError } from "@/lib/api.ts";
import { formatDateTime } from "@/lib/format.ts";
import { progressView } from "@/lib/lab-progress.ts";
import {
  chartModels,
  galleryItems,
  listSeries,
  METRIC_INFO,
  type Metric,
  methodScores,
  variantRows,
} from "@/lib/lab-results.ts";
import { requestErrorMessage } from "@/lib/operation-errors.ts";
import { formatParams } from "@/lib/operation-format.ts";
import { cn } from "@/lib/utils.ts";

const MODE_NAME = { A: "Compare methods", B: "Tune one method", layered: "Layered" } as const;

/** One experiment: progress while it runs, then the charts, the numbers and the attacked images. */
export function ExperimentView({ id, onReset }: { id: string; onReset: () => void }) {
  const query = useExperiment(id);
  const experiment = query.data;
  const notFound = query.error instanceof ApiRequestError && query.error.status === 404;
  const mode = experiment?.result?.kind === "experiment" ? experiment.result.mode : null;

  return (
    <div className="flex flex-col gap-6">
      <Card>
        <CardHeader>
          <CardTitle>Experiment</CardTitle>
          <CardDescription>
            {experiment
              ? `${mode ? `${MODE_NAME[mode]} · ` : ""}started ${formatDateTime(experiment.createdAt)}`
              : "The job runs in the background; this page follows it."}
          </CardDescription>
          <CardAction>
            <Button variant="outline" size="sm" onClick={onReset}>
              <RotateCcw />
              New experiment
            </Button>
          </CardAction>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          {experiment ? (
            <>
              <Settings experiment={experiment} />
              <Progress
                experiment={experiment}
                error={query.error}
                polling={query.polling}
                onRetry={() => query.refetch()}
              />
            </>
          ) : notFound ? (
            <Alert variant="destructive" role="alert">
              This experiment does not exist, or belongs to another account.
            </Alert>
          ) : query.error ? (
            <Alert variant="destructive" role="alert">
              {requestErrorMessage(query.error)}
            </Alert>
          ) : (
            <div className="flex flex-col gap-3" aria-busy>
              <Skeleton className="h-5 w-2/3" />
              <Skeleton className="h-2 w-full" />
            </div>
          )}
        </CardContent>
      </Card>

      {experiment && experiment.type !== "experiment" && (
        <Alert variant="destructive">This operation is not an experiment.</Alert>
      )}
      {experiment?.type === "experiment" &&
        experiment.status === "succeeded" &&
        experiment.result?.kind === "experiment" && (
          <Results
            experiment={experiment}
            result={experiment.result}
            onRefresh={() => query.refetch()}
            refreshing={query.isFetching}
          />
        )}
    </div>
  );
}

function Settings({ experiment }: { experiment: Experiment }) {
  const lines = formatParams(experiment);
  if (lines.length === 0) return null;
  return (
    <ul className="flex flex-wrap gap-1.5" aria-label="Settings">
      {lines.map((line) => (
        <li key={line}>
          <Badge variant="outline">{line}</Badge>
        </li>
      ))}
    </ul>
  );
}

function Progress({
  experiment,
  error,
  polling,
  onRetry,
}: {
  experiment: Experiment;
  error: unknown;
  polling: boolean;
  onRetry: () => void;
}) {
  const view = progressView(experiment);
  if (view.kind === "hidden") return null;
  if (view.kind === "failed") {
    return (
      <Alert variant="destructive" role="alert">
        {view.message}
      </Alert>
    );
  }

  return (
    <div className="flex flex-col gap-2">
      <p className="flex items-center gap-2 text-sm" role="status">
        <Loader2 className="size-4 animate-spin" aria-hidden />
        {view.label}
      </p>
      <progress
        className="h-2 w-full overflow-hidden rounded-full bg-muted accent-primary [&::-moz-progress-bar]:bg-primary [&::-webkit-progress-bar]:bg-muted [&::-webkit-progress-value]:bg-primary [&::-webkit-progress-value]:transition-[width]"
        max={view.max}
        value={view.value}
        aria-label={`Experiment progress, ${view.percent} percent`}
      />
      {error !== null && (
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          <p>
            Lost contact with the server ({requestErrorMessage(error)});{" "}
            {polling ? "still retrying." : "stopped retrying."}
          </p>
          {!polling && (
            <Button variant="outline" size="sm" onClick={onRetry}>
              Check again
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

function Results({
  experiment,
  result,
  onRefresh,
  refreshing,
}: {
  experiment: Experiment;
  result: ExperimentResult;
  onRefresh: () => void;
  refreshing: boolean;
}) {
  const filterId = useId();
  const [metric, setMetric] = useState<Metric>("ber");
  const [seriesFilter, setSeriesFilter] = useState("");

  const series = useMemo(() => listSeries(result), [result]);
  const scores = useMemo(() => methodScores(result), [result]);
  const models = useMemo(() => chartModels(result, metric), [result, metric]);
  const rows = useMemo(() => variantRows(result), [result]);
  const items = useMemo(() => galleryItems(result), [result]);

  const visibleRows = seriesFilter ? rows.filter((r) => r.series.id === seriesFilter) : rows;
  const visibleItems = seriesFilter
    ? items.filter((i) => i.rows.some((r) => r.series.id === seriesFilter))
    : items;
  const hasChannelBer = rows.some((r) => r.channelBer !== null);

  if (result.variants.length === 0) {
    return (
      <Alert>
        <FlaskConical className="mb-1 size-4" aria-hidden />
        The experiment finished without any runs. Start a new one with at least one attack.
      </Alert>
    );
  }

  return (
    <>
      <Card>
        <CardHeader>
          <CardTitle>Methods</CardTitle>
          <CardDescription>
            A {result.messageBytes.toLocaleString()} byte message, hidden and then attacked.
            Capacity and quality describe the stego image before any attack.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <MethodSummary scores={scores} />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Survival by attack strength</CardTitle>
          <CardDescription>
            Weakest setting on the left. A line that stays low (bit errors) or high (success) marks
            a method that holds up against that attack.
          </CardDescription>
          <CardAction>
            <fieldset className="flex rounded-lg border p-0.5">
              <legend className="sr-only">Chart metric</legend>
              {(Object.keys(METRIC_INFO) as Metric[]).map((m) => (
                <button
                  key={m}
                  type="button"
                  aria-pressed={metric === m}
                  onClick={() => setMetric(m)}
                  className={cn(
                    "rounded-md px-2.5 py-1 text-xs font-medium outline-none focus-visible:ring-3 focus-visible:ring-ring/50",
                    metric === m
                      ? "bg-primary text-primary-foreground"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  {METRIC_INFO[m].label}
                </button>
              ))}
            </fieldset>
          </CardAction>
        </CardHeader>
        <CardContent className="flex flex-col gap-5">
          <ul className="flex flex-wrap gap-x-5 gap-y-1.5 text-sm" aria-label="Legend">
            {series.map((s) => (
              <li key={s.id} className="flex items-center gap-2">
                <SeriesKey index={s.index} />
                {s.label}
              </li>
            ))}
          </ul>
          <div className="grid grid-cols-1 gap-6 xl:grid-cols-2">
            {models.map((model) => (
              <AttackChart key={model.group} model={model} metric={metric} />
            ))}
          </div>
          {models.length === 0 && (
            <p className="text-sm text-muted-foreground">
              Only the baseline ran, so there is no attack strength to plot.
            </p>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Results</CardTitle>
          <CardDescription>
            PSNR and SSIM compare the attacked image with the cover. Time covers the attack and
            reading the message back.
          </CardDescription>
          {series.length > 1 && (
            <CardAction className="flex items-center gap-2">
              <Label htmlFor={filterId} className="text-xs text-muted-foreground">
                Show
              </Label>
              <NativeSelect
                id={filterId}
                value={seriesFilter}
                onChange={(e) => setSeriesFilter(e.target.value)}
                className="h-8 w-auto"
              >
                <option value="">All methods</option>
                {series.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.label}
                  </option>
                ))}
              </NativeSelect>
            </CardAction>
          )}
        </CardHeader>
        <CardContent>
          <ResultsTable
            rows={visibleRows}
            showChannelBer={hasChannelBer}
            showMethod={series.length > 1}
          />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Attacked images</CardTitle>
          <CardDescription>
            What each attack did to the picture. Open one to see its numbers or try decoding it.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <VariantGallery
            experiment={experiment}
            items={visibleItems}
            onRefresh={onRefresh}
            refreshing={refreshing}
          />
        </CardContent>
      </Card>
    </>
  );
}
