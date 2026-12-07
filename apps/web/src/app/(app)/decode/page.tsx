import type { Metadata } from "next";
import { Suspense } from "react";
import { PageHeader } from "@/components/page-header.tsx";
import { DecodeView } from "@/components/stego/decode-view.tsx";
import { fileNumber, NAV_ITEMS } from "@/lib/nav.ts";

export const metadata: Metadata = { title: "Decode" };

const item = NAV_ITEMS.find((i) => i.href === "/decode");

export default function DecodePage() {
  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        eyebrow={`File ${fileNumber("/decode")} · Decode`}
        title="Decode"
        description={item?.description}
      />
      {/* The view reads `?image=` and `?operation=` from the URL. */}
      <Suspense>
        <DecodeView />
      </Suspense>
    </div>
  );
}
