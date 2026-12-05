"use client";

import type { ImageDetail } from "@stego/contracts";
import { Download, ShieldAlert, ShieldCheck } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button.tsx";
import { Label } from "@/components/ui/label.tsx";
import { NativeSelect } from "@/components/ui/native-select.tsx";
import { Skeleton } from "@/components/ui/skeleton.tsx";
import { type ImagePixels, useImagePixels } from "@/hooks/use-image-pixels.ts";
import { type DiffStats, differenceMap } from "@/lib/image-diff.ts";
import { sameOriginImageUrl } from "@/lib/storage-url.ts";

const GAINS = [1, 8, 32, 128] as const;

/**
 * Download of the stego image, a before / after slider and the amplified difference map. Each image is
 * fetched once and shared by all three.
 */
export function ImageCompare({
  before,
  after,
  fileName,
}: {
  before: ImageDetail;
  after: ImageDetail;
  fileName: string;
}) {
  const beforePx = useImagePixels(before.url);
  const afterPx = useImagePixels(after.url);

  return (
    <div className="flex flex-col gap-6">
      <DownloadButton image={after} pixels={afterPx} fileName={fileName} />
      <CompareSlider
        beforeSrc={
          beforePx?.status === "ready" ? beforePx.objectUrl : sameOriginImageUrl(before.url)
        }
        afterSrc={afterPx?.status === "ready" ? afterPx.objectUrl : sameOriginImageUrl(after.url)}
        width={after.width}
        height={after.height}
      />
      <DifferenceMap before={beforePx} after={afterPx} />
    </div>
  );
}

function CompareSlider({
  beforeSrc,
  afterSrc,
  width,
  height,
}: {
  beforeSrc: string;
  afterSrc: string;
  width: number;
  height: number;
}) {
  const id = useId();
  const [position, setPosition] = useState(50);

  return (
    <div className="flex flex-col gap-2">
      <div className="flex justify-between text-xs font-medium text-muted-foreground">
        <span>Before (cover)</span>
        <span>After (stego)</span>
      </div>
      <div
        className="relative mx-auto w-full max-w-2xl overflow-hidden rounded-lg border bg-muted/40 select-none"
        style={{ aspectRatio: `${width} / ${height}` }}
      >
        {/* biome-ignore lint/performance/noImgElement: stego PNGs are shown as stored. */}
        <img
          src={afterSrc}
          alt="After: with the hidden message"
          className="absolute inset-0 size-full object-contain"
          draggable={false}
        />
        {/* biome-ignore lint/performance/noImgElement: stego PNGs are shown as stored. */}
        <img
          src={beforeSrc}
          alt="Before: the cover"
          className="absolute inset-0 size-full object-contain"
          style={{ clipPath: `inset(0 ${100 - position}% 0 0)` }}
          draggable={false}
        />
        <div
          aria-hidden
          className="pointer-events-none absolute inset-y-0 w-0.5 bg-white shadow-[0_0_0_1px_rgba(0,0,0,0.4)]"
          style={{ left: `calc(${position}% - 1px)` }}
        />
        <label htmlFor={id} className="sr-only">
          Compare position
        </label>
        <input
          id={id}
          type="range"
          min={0}
          max={100}
          step={0.5}
          value={position}
          onChange={(e) => setPosition(Number(e.target.value))}
          className="absolute inset-0 size-full cursor-ew-resize opacity-0"
        />
      </div>
      <p className="text-center text-xs text-muted-foreground">
        Drag across the image or use the arrow keys. The change is usually invisible; the difference
        map shows it.
      </p>
    </div>
  );
}

function DifferenceMap({
  before,
  after,
}: {
  before: ImagePixels | null;
  after: ImagePixels | null;
}) {
  const id = useId();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [gain, setGain] = useState<number>(32);
  const [stats, setStats] = useState<DiffStats | null>(null);

  const a = before?.status === "ready" ? before.pixels : null;
  const b = after?.status === "ready" ? after.pixels : null;
  const ready = a !== null && b !== null;
  const sameSize = ready && a.width === b.width && a.height === b.height;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!a || !b || a.width !== b.width || a.height !== b.height || !canvas) return;
    canvas.width = b.width;
    canvas.height = b.height;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const out = ctx.createImageData(b.width, b.height);
    setStats(differenceMap(a.data, b.data, gain, out.data));
    ctx.putImageData(out, 0, 0);
  }, [a, b, gain]);

  if (before?.status === "error" || after?.status === "error") {
    return (
      <p className="text-sm text-muted-foreground">
        The difference map needs the image bytes, which could not be fetched from storage.
      </p>
    );
  }
  if (!ready) return <Skeleton className="aspect-video w-full max-w-2xl self-center" />;
  if (!sameSize) {
    return <p className="text-sm text-muted-foreground">The images differ in size.</p>;
  }

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h3 className="text-sm font-medium">Difference map</h3>
          <p className="text-xs text-muted-foreground">|cover − stego| per channel, amplified.</p>
        </div>
        <div className="flex items-center gap-2">
          <Label htmlFor={id} className="text-xs">
            Gain
          </Label>
          <NativeSelect
            id={id}
            className="h-8 w-24"
            value={gain}
            onChange={(e) => setGain(Number(e.target.value))}
          >
            {GAINS.map((g) => (
              <option key={g} value={g}>
                ×{g}
              </option>
            ))}
          </NativeSelect>
        </div>
      </div>
      <canvas
        ref={canvasRef}
        className="mx-auto w-full max-w-2xl rounded-lg border bg-black [image-rendering:pixelated]"
        aria-label="Amplified difference between the cover and the stego image"
      />
      {stats && (
        <p className="text-xs text-muted-foreground tabular-nums">
          {stats.changedPixels.toLocaleString()} of {stats.totalPixels.toLocaleString()} pixels
          changed ({((stats.changedPixels / stats.totalPixels) * 100).toFixed(2)}%), largest channel
          change {stats.maxDelta}.
        </p>
      )}
    </div>
  );
}

async function sha256Hex(blob: Blob): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", await blob.arrayBuffer());
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Saves the stored PNG byte for byte: the fetched blob is handed to the browser as is, never drawn and
 * re-encoded. Its SHA-256 is checked against the stored one. Falls back to the presigned URL.
 */
function DownloadButton({
  image,
  pixels,
  fileName,
}: {
  image: ImageDetail;
  pixels: ImagePixels | null;
  fileName: string;
}) {
  const blob = pixels?.status === "ready" ? pixels.blob : null;
  const [verified, setVerified] = useState<boolean | null>(null);

  useEffect(() => {
    setVerified(null);
    if (!blob || !crypto.subtle) return;
    let cancelled = false;
    sha256Hex(blob).then(
      (hash) => !cancelled && setVerified(hash === image.sha256),
      () => undefined,
    );
    return () => {
      cancelled = true;
    };
  }, [blob, image.sha256]);

  const href = pixels?.status === "ready" ? pixels.objectUrl : sameOriginImageUrl(image.url);

  return (
    <div className="flex flex-wrap items-center gap-3">
      <Button asChild>
        <a
          href={href}
          download={fileName}
          {...(pixels?.status === "ready" ? {} : { target: "_blank", rel: "noopener noreferrer" })}
        >
          <Download />
          Download PNG
        </a>
      </Button>
      {verified === true && (
        <span className="flex items-center gap-1 text-xs text-muted-foreground">
          <ShieldCheck className="size-3.5 text-emerald-600" />
          SHA-256 matches the stored image
        </span>
      )}
      {verified === false && (
        <span className="flex items-center gap-1 text-xs text-destructive">
          <ShieldAlert className="size-3.5" />
          The downloaded bytes differ from the stored image
        </span>
      )}
    </div>
  );
}
