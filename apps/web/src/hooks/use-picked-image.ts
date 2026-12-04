"use client";

import { ImageDetail, type ImageMeta } from "@stego/contracts";
import { useState } from "react";
import { useApiQuery } from "@/hooks/use-api-query.ts";

/**
 * The image chosen in a form, preselected from `initialImageId` (a `?image=` link from the gallery or
 * an encode result) until the user picks another one.
 */
export function usePickedImage(initialImageId: string | null) {
  const [picked, setPicked] = useState<ImageMeta | null | undefined>(undefined);
  const initial = useApiQuery(
    `/api/v1/images/${encodeURIComponent(initialImageId ?? "")}`,
    ImageDetail,
    {
      enabled: initialImageId !== null && picked === undefined,
      retry: false,
    },
  );
  const usingInitial = picked === undefined && initialImageId !== null;

  return {
    image: picked === undefined ? (initial.data ?? null) : picked,
    setImage: (image: ImageMeta | null) => setPicked(image),
    /** The linked image is still loading. */
    loading: usingInitial && initial.isPending,
    /** The linked image does not exist (deleted, or someone else's). */
    notFound: usingInitial && initial.isError,
  };
}
