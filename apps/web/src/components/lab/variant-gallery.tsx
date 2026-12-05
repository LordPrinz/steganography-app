"use client";

import type { Experiment } from "@stego/contracts";
import { ChevronLeft, ChevronRight, ExternalLink, ImageOff, ScanSearch } from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";
import { SeriesKey } from "@/components/lab/series-style.tsx";
import { Badge } from "@/components/ui/badge.tsx";
import { Button } from "@/components/ui/button.tsx";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet.tsx";
import {
  formatBer,
  formatMs,
  formatPsnr,
  formatSsim,
  type GalleryItem,
  variantImage,
} from "@/lib/lab-results.ts";
import { sameOriginImageUrl } from "@/lib/storage-url.ts";
import { cn } from "@/lib/utils.ts";

type Availability = "ready" | "expired" | "not-stored";

function availability(
  experiment: Pick<Experiment, "variantImages">,
  item: GalleryItem,
  broken: ReadonlySet<string>,
): Availability {
  if (item.imageId === null) return "not-stored";
  if (broken.has(item.imageId) || !variantImage(experiment, item.imageId)) return "expired";
  return "ready";
}

const MISSING_TEXT: Record<Exclude<Availability, "ready">, string> = {
  expired: "Expired",
  "not-stored": "Not stored",
};

/** Thumbnails of the attacked images; one click opens a larger preview with the run's numbers. */
export function VariantGallery({
  experiment,
  items,
  onRefresh,
  refreshing,
}: {
  experiment: Pick<Experiment, "variantImages">;
  items: GalleryItem[];
  onRefresh: () => void;
  refreshing: boolean;
}) {
  const [selected, setSelected] = useState<string | null>(null);
  // Images whose presigned URL stopped working while the page stayed open.
  const [broken, setBroken] = useState<ReadonlySet<string>>(new Set());
  const markBroken = (id: string) => setBroken((s) => new Set(s).add(id));
  // Fresh presigned URLs (a reload) get another chance.
  const urls = Object.values(experiment.variantImages)
    .map((v) => v.url)
    .join("\n");
  // biome-ignore lint/correctness/useExhaustiveDependencies: reset only when the URLs change
  useEffect(() => setBroken(new Set()), [urls]);

  const index = items.findIndex((i) => i.key === selected);
  const current = index >= 0 ? items[index] : undefined;
  const missing = items.filter((i) => availability(experiment, i, broken) !== "ready").length;

  return (
    <div className="flex flex-col gap-4">
      {missing > 0 && (
        <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted-foreground">
          {missing} of {items.length} previews are unavailable. Attacked images are kept for a day,
          and an image that is too large or over your storage limit is never kept.
          <Button
            variant="outline"
            size="xs"
            onClick={() => {
              setBroken(new Set());
              onRefresh();
            }}
            disabled={refreshing}
          >
            Reload previews
          </Button>
        </p>
      )}
      <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-6">
        {items.map((item) => {
          const state = availability(experiment, item, broken);
          const image = variantImage(experiment, item.imageId);
          const okCount = item.rows.filter((r) => r.success).length;
          return (
            <li key={item.key}>
              <button
                type="button"
                onClick={() => setSelected(item.key)}
                disabled={state !== "ready"}
                className="group flex w-full flex-col gap-2 rounded-xl border p-2 text-left outline-none transition-colors hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:hover:bg-transparent"
                aria-label={`${item.rows.map((r) => r.series.label).join(", ")}: ${item.attack}. ${
                  state === "ready" ? "Open preview" : MISSING_TEXT[state]
                }`}
              >
                <div className="relative aspect-square overflow-hidden rounded-lg bg-muted">
                  {state === "ready" && image ? (
                    // biome-ignore lint/performance/noImgElement: presigned storage URL, Next's optimizer is off
                    <img
                      src={sameOriginImageUrl(image.url)}
                      alt=""
                      loading="lazy"
                      decoding="async"
                      width={image.width}
                      height={image.height}
                      onError={() => item.imageId && markBroken(item.imageId)}
                      className="size-full object-cover"
                    />
                  ) : (
                    <div className="flex size-full flex-col items-center justify-center gap-1 text-xs text-muted-foreground">
                      <ImageOff className="size-5" aria-hidden />
                      {MISSING_TEXT[state === "ready" ? "expired" : state]}
                    </div>
                  )}
                </div>
                <div className="flex flex-col gap-1 px-0.5">
                  <span className="truncate text-xs font-medium">{item.attack}</span>
                  <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
                    <SeriesKey index={item.rows[0]?.series.index ?? 0} className="w-5" />
                    <span className="truncate">
                      {item.rows.length > 1
                        ? `${item.rows.length} layers`
                        : item.rows[0]?.series.label}
                    </span>
                  </span>
                  <Badge
                    variant={okCount === item.rows.length ? "secondary" : "destructive"}
                    className="w-fit"
                  >
                    {okCount === item.rows.length
                      ? "Recovered"
                      : okCount === 0
                        ? "Lost"
                        : `${okCount}/${item.rows.length} recovered`}
                  </Badge>
                </div>
              </button>
            </li>
          );
        })}
      </ul>

      <Sheet open={current !== undefined} onOpenChange={(open) => !open && setSelected(null)}>
        <SheetContent className="overflow-y-auto data-[side=right]:w-full data-[side=right]:sm:max-w-xl!">
          {current && (
            <Preview
              key={current.key}
              experiment={experiment}
              item={current}
              onBroken={markBroken}
              position={`${index + 1} of ${items.length}`}
              onPrev={index > 0 ? () => setSelected(items[index - 1]?.key ?? null) : undefined}
              onNext={
                index < items.length - 1
                  ? () => setSelected(items[index + 1]?.key ?? null)
                  : undefined
              }
            />
          )}
        </SheetContent>
      </Sheet>
    </div>
  );
}

function Preview({
  experiment,
  item,
  position,
  onPrev,
  onNext,
  onBroken,
}: {
  experiment: Pick<Experiment, "variantImages">;
  item: GalleryItem;
  position: string;
  onPrev?: () => void;
  onNext?: () => void;
  onBroken: (id: string) => void;
}) {
  const image = variantImage(experiment, item.imageId);
  const [failed, setFailed] = useState(false);

  return (
    <>
      <SheetHeader className="pr-12">
        <SheetTitle>{item.attack}</SheetTitle>
        <SheetDescription>
          {item.rows.map((r) => r.series.label).join(" + ")} · {position}
        </SheetDescription>
      </SheetHeader>
      <div className="flex flex-col gap-4 px-4 pb-4">
        <div className="overflow-hidden rounded-lg bg-muted">
          {image && !failed ? (
            // biome-ignore lint/performance/noImgElement: presigned storage URL, Next's optimizer is off
            <img
              key={image.id}
              src={sameOriginImageUrl(image.url)}
              alt={`Result of ${item.attack}`}
              width={image.width}
              height={image.height}
              onError={() => {
                setFailed(true);
                onBroken(image.id);
              }}
              className="mx-auto max-h-[55vh] w-auto max-w-full object-contain"
            />
          ) : (
            <p className="p-8 text-center text-sm text-muted-foreground">
              This image is no longer available.
            </p>
          )}
        </div>

        {item.rows.map((row) => (
          <section key={row.key} className="flex flex-col gap-2 rounded-lg border p-3">
            <h3 className="flex items-center gap-2 text-sm font-medium">
              <SeriesKey index={row.series.index} />
              {row.series.label}
              <Badge variant={row.success ? "secondary" : "destructive"} className="ml-auto">
                {row.success ? "Recovered" : "Lost"}
              </Badge>
            </h3>
            <dl className="grid grid-cols-3 gap-3 text-sm">
              <Metric label="BER" value={formatBer(row.ber)} />
              <Metric label="PSNR" value={formatPsnr(row.psnr)} />
              <Metric label="SSIM" value={formatSsim(row.ssim)} />
              {row.channelBer !== null && (
                <Metric label="Channel BER" value={formatBer(row.channelBer)} />
              )}
              <Metric label="Time" value={formatMs(row.timeMs)} />
            </dl>
          </section>
        ))}

        <div className="flex flex-wrap items-center gap-2">
          {image && (
            <>
              <Button variant="outline" size="sm" asChild>
                <a href={image.url} target="_blank" rel="noopener noreferrer">
                  <ExternalLink />
                  Open full size
                </a>
              </Button>
              <Button variant="outline" size="sm" asChild>
                <Link href={`/decode?image=${image.id}`}>
                  <ScanSearch />
                  Try decoding it
                </Link>
              </Button>
            </>
          )}
          <span className={cn("ml-auto flex gap-1")}>
            <Button variant="ghost" size="icon-sm" onClick={onPrev} disabled={!onPrev}>
              <ChevronLeft />
              <span className="sr-only">Previous image</span>
            </Button>
            <Button variant="ghost" size="icon-sm" onClick={onNext} disabled={!onNext}>
              <ChevronRight />
              <span className="sr-only">Next image</span>
            </Button>
          </span>
        </div>
      </div>
    </>
  );
}

function Metric({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex flex-col gap-0.5">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="font-medium tabular-nums">{value}</dd>
    </div>
  );
}
