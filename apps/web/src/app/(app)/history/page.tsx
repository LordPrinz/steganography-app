import type { Metadata } from "next";
import { Suspense } from "react";
import { HistoryView } from "@/components/history/history-view.tsx";
import { PageHeader } from "@/components/page-header.tsx";
import { fileNumber, NAV_ITEMS } from "@/lib/nav.ts";

export const metadata: Metadata = { title: "History" };

const item = NAV_ITEMS.find((i) => i.href === "/history");

export default function HistoryPage() {
  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        eyebrow={`File ${fileNumber("/history")} · History`}
        title="History"
        description={item?.description}
      />
      {/* The view keeps its filters in the URL. */}
      <Suspense>
        <HistoryView />
      </Suspense>
    </div>
  );
}
