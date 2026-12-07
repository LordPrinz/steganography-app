import type { Metadata } from "next";
import { Suspense } from "react";
import { PageHeader } from "@/components/page-header.tsx";
import { EncodeView } from "@/components/stego/encode-view.tsx";
import { fileNumber, NAV_ITEMS } from "@/lib/nav.ts";

export const metadata: Metadata = { title: "Encode" };

const item = NAV_ITEMS.find((i) => i.href === "/encode");

export default function EncodePage() {
  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        eyebrow={`File ${fileNumber("/encode")} · Encode`}
        title="Encode"
        description={item?.description}
      />
      {/* The view reads `?operation=` from the URL. */}
      <Suspense>
        <EncodeView />
      </Suspense>
    </div>
  );
}
