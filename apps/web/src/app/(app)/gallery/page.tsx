import type { Metadata } from "next";
import { Suspense } from "react";
import { GalleryView } from "@/components/gallery/gallery-view.tsx";
import { PageHeader } from "@/components/page-header.tsx";
import { fileNumber, NAV_ITEMS } from "@/lib/nav.ts";

export const metadata: Metadata = { title: "Gallery" };

const item = NAV_ITEMS.find((i) => i.href === "/gallery");

export default function GalleryPage() {
  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        eyebrow={`File ${fileNumber("/gallery")} · Gallery`}
        title="Gallery"
        description={item?.description}
      />
      {/* The view reads `?image=` (the open preview) from the URL. */}
      <Suspense>
        <GalleryView />
      </Suspense>
    </div>
  );
}
