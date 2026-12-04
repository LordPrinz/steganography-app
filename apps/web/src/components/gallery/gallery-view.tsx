"use client";

import { ImageDetail, type ImageMeta, ImagePage } from "@stego/contracts";
import {
  type QueryClient,
  useInfiniteQuery,
  useMutation,
  useQueryClient,
} from "@tanstack/react-query";
import { Download, ImageOff, Images, Loader2, LockKeyhole, ScanSearch, Trash2 } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useState } from "react";
import { Alert } from "@/components/ui/alert.tsx";
import { Badge } from "@/components/ui/badge.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Card } from "@/components/ui/card.tsx";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet.tsx";
import { Skeleton } from "@/components/ui/skeleton.tsx";
import { useApiQuery } from "@/hooks/use-api-query.ts";
import { apiDelete, apiGet } from "@/lib/api.ts";
import { formatBytes, formatDateTime } from "@/lib/format.ts";
import { requestErrorMessage } from "@/lib/operation-errors.ts";
import { sameOriginImageUrl } from "@/lib/storage-url.ts";

const PAGE_SIZE = 24;
const IMAGES_PREFIX = "/api/v1/images";

/** Drops every cached image list and the detail of `id`, after it was deleted. */
export function forgetImage(queryClient: QueryClient, id: string) {
  queryClient.removeQueries({ queryKey: [`${IMAGES_PREFIX}/${id}`] });
  return queryClient.invalidateQueries({
    predicate: (q) => typeof q.queryKey[0] === "string" && q.queryKey[0].startsWith(IMAGES_PREFIX),
  });
}

export function GalleryView() {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const previewId = searchParams.get("image");

  const images = useInfiniteQuery({
    queryKey: [IMAGES_PREFIX, "gallery"],
    queryFn: ({ pageParam }) =>
      apiGet(
        `${IMAGES_PREFIX}?limit=${PAGE_SIZE}${pageParam ? `&cursor=${encodeURIComponent(pageParam)}` : ""}`,
        ImagePage,
      ),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.nextCursor,
  });

  const all = images.data?.pages.flatMap((p) => p.images) ?? [];

  function preview(id: string | null) {
    router.replace(id ? `${pathname}?image=${id}` : pathname, { scroll: false });
  }

  return (
    <>
      {images.isPending ? (
        <GalleryGrid>
          {Array.from({ length: 8 }, (_, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: static placeholders.
            <Skeleton key={i} className="aspect-square w-full rounded-xl" />
          ))}
        </GalleryGrid>
      ) : images.isError ? (
        <Alert variant="destructive" role="alert">
          {requestErrorMessage(images.error)}
        </Alert>
      ) : all.length === 0 ? (
        <EmptyGallery />
      ) : (
        <div className="flex flex-col gap-4">
          <GalleryGrid>
            {all.map((image) => (
              <ImageCard key={image.id} image={image} onOpen={() => preview(image.id)} />
            ))}
          </GalleryGrid>
          {images.hasNextPage && (
            <Button
              variant="outline"
              className="self-center"
              disabled={images.isFetchingNextPage}
              onClick={() => images.fetchNextPage()}
            >
              {images.isFetchingNextPage && <Loader2 className="animate-spin" />}
              Load more
            </Button>
          )}
        </div>
      )}
      <PreviewSheet imageId={previewId} onClose={() => preview(null)} />
    </>
  );
}

function GalleryGrid({ children }: { children: React.ReactNode }) {
  return (
    <ul className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4 [&>*]:list-none">
      {children}
    </ul>
  );
}

function EmptyGallery() {
  return (
    <Card className="flex flex-col items-center gap-3 px-6 py-12 text-center">
      <Images className="size-8 text-muted-foreground" />
      <div className="flex flex-col gap-1">
        <p className="font-medium">No images yet</p>
        <p className="text-sm text-muted-foreground">
          Images you upload to encode or decode, and the stego images you create, appear here.
        </p>
      </div>
      <Button asChild>
        <Link href="/encode">
          <LockKeyhole />
          Hide a message
        </Link>
      </Button>
    </Card>
  );
}

/** The presigned URL of an image, fetched per card; null while loading, "error" when it failed. */
function useImageUrl(id: string | null) {
  const detail = useApiQuery(`${IMAGES_PREFIX}/${id}`, ImageDetail, {
    enabled: id !== null,
    staleTime: 5 * 60_000,
    retry: false,
  });
  return detail;
}

function Thumbnail({ id, className }: { id: string; className?: string }) {
  const detail = useImageUrl(id);
  if (detail.isPending) return <Skeleton className={className} />;
  if (detail.isError) {
    return (
      <div className={`flex items-center justify-center bg-muted/40 ${className ?? ""}`}>
        <ImageOff className="size-6 text-muted-foreground" />
      </div>
    );
  }
  return (
    // biome-ignore lint/performance/noImgElement: presigned PNGs are shown as stored.
    <img
      src={detail.data.url}
      alt=""
      loading="lazy"
      className={`bg-muted/40 object-contain ${className ?? ""}`}
    />
  );
}

function ImageCard({ image, onOpen }: { image: ImageMeta; onOpen: () => void }) {
  const queryClient = useQueryClient();
  const [confirming, setConfirming] = useState(false);
  const remove = useMutation({
    mutationFn: () => apiDelete(`${IMAGES_PREFIX}/${image.id}`),
    onSuccess: () => forgetImage(queryClient, image.id),
  });

  return (
    <li className="group flex flex-col overflow-hidden rounded-xl border bg-card">
      <button
        type="button"
        onClick={onOpen}
        className="relative focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
        aria-label={`Open ${image.kind} image ${image.width} × ${image.height}`}
      >
        <Thumbnail id={image.id} className="aspect-square w-full" />
        <Badge
          variant={image.kind === "stego" ? "default" : "secondary"}
          className="absolute top-2 left-2"
        >
          {image.kind}
        </Badge>
      </button>
      <div className="flex items-center justify-between gap-2 p-2.5 text-xs">
        <div className="flex min-w-0 flex-col">
          <span className="font-medium tabular-nums">
            {image.width} × {image.height} · {formatBytes(image.sizeBytes)}
          </span>
          <span className="truncate text-muted-foreground">{formatDateTime(image.createdAt)}</span>
        </div>
        {confirming ? (
          <div className="flex shrink-0 gap-1">
            <Button
              size="xs"
              variant="destructive"
              disabled={remove.isPending}
              onClick={() => remove.mutate()}
            >
              {remove.isPending ? <Loader2 className="animate-spin" /> : "Delete"}
            </Button>
            <Button
              size="xs"
              variant="ghost"
              disabled={remove.isPending}
              onClick={() => {
                remove.reset();
                setConfirming(false);
              }}
            >
              Cancel
            </Button>
          </div>
        ) : (
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label="Delete image"
            onClick={() => setConfirming(true)}
          >
            <Trash2 />
          </Button>
        )}
      </div>
      {remove.isError && (
        <p role="alert" className="px-2.5 pb-2.5 text-xs text-destructive">
          {requestErrorMessage(remove.error)}
        </p>
      )}
    </li>
  );
}

function PreviewSheet({ imageId, onClose }: { imageId: string | null; onClose: () => void }) {
  const queryClient = useQueryClient();
  const detail = useImageUrl(imageId);
  const remove = useMutation({
    mutationFn: (id: string) => apiDelete(`${IMAGES_PREFIX}/${id}`),
    onSuccess: async (_, id) => {
      onClose();
      await forgetImage(queryClient, id);
    },
  });
  const [confirming, setConfirming] = useState(false);
  const image = detail.data;

  return (
    <Sheet
      open={imageId !== null}
      onOpenChange={(open) => {
        if (!open) {
          setConfirming(false);
          remove.reset();
          onClose();
        }
      }}
    >
      <SheetContent className="w-full overflow-y-auto sm:max-w-lg">
        <SheetHeader>
          <SheetTitle>
            {image ? `${image.width} × ${image.height} ${image.kind} image` : "Image"}
          </SheetTitle>
          <SheetDescription>
            {image ? formatDateTime(image.createdAt) : detail.isError ? "Not found" : "Loading…"}
          </SheetDescription>
        </SheetHeader>
        <div className="flex flex-col gap-4 px-4">
          {detail.isError ? (
            <Alert>This image no longer exists.</Alert>
          ) : !image ? (
            <Skeleton className="aspect-square w-full" />
          ) : (
            <>
              {/* biome-ignore lint/performance/noImgElement: presigned PNGs are shown as stored. */}
              <img
                src={image.url}
                alt=""
                className="max-h-[60vh] w-full rounded-lg border bg-muted/40 object-contain"
              />
              <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
                <dt className="text-muted-foreground">Kind</dt>
                <dd>{image.kind}</dd>
                <dt className="text-muted-foreground">Size</dt>
                <dd className="tabular-nums">
                  {image.width} × {image.height} px · {formatBytes(image.sizeBytes)}
                </dd>
                <dt className="text-muted-foreground">SHA-256</dt>
                <dd className="font-mono text-xs break-all">{image.sha256}</dd>
              </dl>
            </>
          )}
          {remove.isError && (
            <Alert variant="destructive" role="alert">
              {requestErrorMessage(remove.error)}
            </Alert>
          )}
        </div>
        {image && (
          <SheetFooter className="flex-row flex-wrap gap-2">
            <Button asChild size="sm">
              <Link href={`/encode?image=${image.id}`}>
                <LockKeyhole />
                Encode
              </Link>
            </Button>
            <Button asChild size="sm" variant="outline">
              <Link href={`/decode?image=${image.id}`}>
                <ScanSearch />
                Decode
              </Link>
            </Button>
            <Button asChild size="sm" variant="outline">
              {/* Same-origin through the storage proxy, so `download` keeps the exact bytes and a name. */}
              <a
                href={sameOriginImageUrl(image.url)}
                download={`${image.kind}-${image.id.slice(0, 8)}.png`}
              >
                <Download />
                Download
              </a>
            </Button>
            {confirming ? (
              <Button
                size="sm"
                variant="destructive"
                disabled={remove.isPending}
                onClick={() => remove.mutate(image.id)}
              >
                {remove.isPending ? <Loader2 className="animate-spin" /> : <Trash2 />}
                Confirm delete
              </Button>
            ) : (
              <Button size="sm" variant="ghost" onClick={() => setConfirming(true)}>
                <Trash2 />
                Delete
              </Button>
            )}
          </SheetFooter>
        )}
      </SheetContent>
    </Sheet>
  );
}
