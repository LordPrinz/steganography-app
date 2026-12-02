"use client";

import { ImageDetail, ImageMeta, ImagePage, MAX_UPLOAD_BYTES } from "@stego/contracts";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ImageUp, Loader2, X } from "lucide-react";
import { type DragEvent, useId, useRef, useState } from "react";
import { Alert } from "@/components/ui/alert.tsx";
import { Badge } from "@/components/ui/badge.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Skeleton } from "@/components/ui/skeleton.tsx";
import { useApiQuery } from "@/hooks/use-api-query.ts";
import { apiPost } from "@/lib/api.ts";
import { requestErrorMessage } from "@/lib/operation-errors.ts";
import { cn } from "@/lib/utils.ts";

const RECENT_PATH = "/api/v1/images?limit=12";
const ACCEPT = "image/png,image/jpeg,image/webp";

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/** Upload a new image or pick one of the latest stored ones. */
export function ImagePicker({
  value,
  onChange,
  disabled,
}: {
  value: ImageMeta | null;
  onChange: (image: ImageMeta | null) => void;
  disabled?: boolean;
}) {
  if (value) {
    return <SelectedImage image={value} onClear={() => onChange(null)} disabled={disabled} />;
  }
  return (
    <div className="flex flex-col gap-4">
      <UploadZone onUploaded={onChange} disabled={disabled} />
      <RecentImages onPick={onChange} disabled={disabled} />
    </div>
  );
}

function UploadZone({
  onUploaded,
  disabled,
}: {
  onUploaded: (image: ImageMeta) => void;
  disabled?: boolean;
}) {
  const queryClient = useQueryClient();
  const inputId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);

  const upload = useMutation({
    mutationFn: (file: File) => {
      const form = new FormData();
      form.append("file", file);
      return apiPost("/api/v1/images", form, ImageMeta);
    },
    onSuccess: (image) => {
      queryClient.invalidateQueries({ queryKey: [RECENT_PATH] });
      onUploaded(image);
    },
  });

  function send(file: File | undefined) {
    if (!file) return;
    setLocalError(null);
    upload.reset();
    if (file.size > MAX_UPLOAD_BYTES) {
      setLocalError(`The file is larger than ${formatBytes(MAX_UPLOAD_BYTES)}.`);
      return;
    }
    upload.mutate(file);
  }

  function onDrop(event: DragEvent) {
    event.preventDefault();
    setDragging(false);
    if (!disabled && !upload.isPending) send(event.dataTransfer.files[0]);
  }

  const error = localError ?? (upload.isError ? requestErrorMessage(upload.error) : null);

  return (
    <div className="flex flex-col gap-2">
      <label
        htmlFor={inputId}
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={onDrop}
        className={cn(
          "flex cursor-pointer flex-col items-center justify-center gap-2 rounded-lg border border-dashed px-4 py-8 text-center text-sm transition-colors hover:bg-muted/50",
          dragging && "border-ring bg-muted/50",
          (disabled || upload.isPending) && "pointer-events-none opacity-60",
        )}
      >
        {upload.isPending ? (
          <Loader2 className="size-6 animate-spin text-muted-foreground" />
        ) : (
          <ImageUp className="size-6 text-muted-foreground" />
        )}
        <span className="font-medium">
          {upload.isPending ? "Uploading…" : "Drop an image here or click to choose"}
        </span>
        <span className="text-xs text-muted-foreground">
          PNG, JPEG or WebP up to {formatBytes(MAX_UPLOAD_BYTES)}. Stored as a lossless PNG.
        </span>
      </label>
      <input
        ref={inputRef}
        id={inputId}
        type="file"
        accept={ACCEPT}
        className="sr-only"
        disabled={disabled || upload.isPending}
        onChange={(e) => {
          send(e.target.files?.[0]);
          e.target.value = "";
        }}
      />
      {error && (
        <Alert variant="destructive" role="alert">
          {error}
        </Alert>
      )}
    </div>
  );
}

function RecentImages({
  onPick,
  disabled,
}: {
  onPick: (image: ImageMeta) => void;
  disabled?: boolean;
}) {
  const { data, isPending, isError } = useApiQuery(RECENT_PATH, ImagePage);

  return (
    <div className="flex flex-col gap-2">
      <h3 className="text-sm font-medium">Or pick a stored image</h3>
      {isPending ? (
        <div className="grid gap-2 sm:grid-cols-2">
          <Skeleton className="h-12" />
          <Skeleton className="h-12" />
        </div>
      ) : isError ? (
        <p className="text-sm text-muted-foreground">Could not load your images.</p>
      ) : data.images.length === 0 ? (
        <p className="text-sm text-muted-foreground">No stored images yet.</p>
      ) : (
        <ul className="grid max-h-64 gap-2 overflow-y-auto sm:grid-cols-2">
          {data.images.map((image) => (
            <li key={image.id}>
              <button
                type="button"
                disabled={disabled}
                onClick={() => onPick(image)}
                className="flex w-full items-center justify-between gap-2 rounded-lg border px-3 py-2 text-left text-sm transition-colors hover:bg-muted/50 focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none disabled:opacity-50"
              >
                <span className="flex flex-col">
                  <span className="font-medium tabular-nums">
                    {image.width} × {image.height}
                  </span>
                  <span className="text-xs text-muted-foreground">
                    {new Date(image.createdAt).toLocaleString()} · {formatBytes(image.sizeBytes)}
                  </span>
                </span>
                <Badge variant={image.kind === "stego" ? "default" : "secondary"}>
                  {image.kind}
                </Badge>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function SelectedImage({
  image,
  onClear,
  disabled,
}: {
  image: ImageMeta;
  onClear: () => void;
  disabled?: boolean;
}) {
  // The presigned URL is short-lived; refetch it rather than keep a stale one.
  const detail = useApiQuery(`/api/v1/images/${image.id}`, ImageDetail, { staleTime: 60_000 });

  return (
    <div className="flex items-start gap-4">
      <div className="flex size-28 shrink-0 items-center justify-center overflow-hidden rounded-lg border bg-muted/40">
        {detail.data ? (
          // biome-ignore lint/performance/noImgElement: presigned PNG shown as stored, never optimised.
          <img
            src={detail.data.url}
            alt="Selected"
            className="size-full object-contain [image-rendering:pixelated]"
          />
        ) : detail.isError ? (
          <span className="px-2 text-center text-xs text-muted-foreground">No preview</span>
        ) : (
          <Skeleton className="size-full" />
        )}
      </div>
      <div className="flex min-w-0 flex-1 flex-col gap-1 text-sm">
        <div className="flex items-center gap-2">
          <span className="font-medium tabular-nums">
            {image.width} × {image.height} px
          </span>
          <Badge variant={image.kind === "stego" ? "default" : "secondary"}>{image.kind}</Badge>
        </div>
        <span className="text-muted-foreground">
          {formatBytes(image.sizeBytes)} · {new Date(image.createdAt).toLocaleString()}
        </span>
        <span className="truncate font-mono text-xs text-muted-foreground" title={image.sha256}>
          sha256 {image.sha256.slice(0, 16)}…
        </span>
      </div>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        onClick={onClear}
        disabled={disabled}
        aria-label="Choose another image"
      >
        <X />
      </Button>
    </div>
  );
}
