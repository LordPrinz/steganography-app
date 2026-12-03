"use client";

import { useEffect, useState } from "react";
import { sameOriginImageUrl } from "@/lib/storage-url.ts";

export type ImagePixels =
  | { status: "loading" }
  | { status: "ready"; blob: Blob; objectUrl: string; pixels: ImageData }
  /** The bytes could not be fetched (e.g. storage unreachable); the plain URL may still display. */
  | { status: "error" };

/** Decodes a PNG into RGBA pixels without colour management, so stego bits are kept as stored. */
async function decodePixels(blob: Blob): Promise<ImageData> {
  const bitmap = await createImageBitmap(blob, {
    colorSpaceConversion: "none",
    premultiplyAlpha: "none",
  });
  try {
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) throw new Error("2D canvas unavailable");
    ctx.drawImage(bitmap, 0, 0);
    return ctx.getImageData(0, 0, bitmap.width, bitmap.height);
  } finally {
    bitmap.close();
  }
}

/**
 * The exact bytes and decoded pixels of an image, from a local file or a presigned URL (fetched through
 * the same-origin storage proxy). The object URL is revoked when the source changes.
 */
export function useImagePixels(source: Blob | string | null): ImagePixels | null {
  const [state, setState] = useState<ImagePixels | null>(null);

  useEffect(() => {
    if (source === null) {
      setState(null);
      return;
    }
    let cancelled = false;
    let objectUrl: string | null = null;
    setState({ status: "loading" });
    (async () => {
      try {
        let blob: Blob;
        if (typeof source === "string") {
          const res = await fetch(sameOriginImageUrl(source), { credentials: "omit" });
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          blob = await res.blob();
        } else {
          blob = source;
        }
        const pixels = await decodePixels(blob);
        if (cancelled) return;
        objectUrl = URL.createObjectURL(blob);
        setState({ status: "ready", blob, objectUrl, pixels });
      } catch {
        if (!cancelled) setState({ status: "error" });
      }
    })();
    return () => {
      cancelled = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [source]);

  return state;
}
