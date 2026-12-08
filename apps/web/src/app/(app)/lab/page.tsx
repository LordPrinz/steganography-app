import type { Metadata } from "next";
import { Suspense } from "react";
import { LabView } from "@/components/lab/lab-view.tsx";
import { PageHeader } from "@/components/page-header.tsx";
import { fileNumber, NAV_ITEMS } from "@/lib/nav.ts";

export const metadata: Metadata = { title: "Lab" };

const item = NAV_ITEMS.find((i) => i.href === "/lab");

export default function LabPage() {
  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        eyebrow={`File ${fileNumber("/lab")} · Lab`}
        title="Lab"
        description={item?.description}
      />
      {/* The view reads `?experiment=` and `?image=` from the URL. */}
      <Suspense>
        <LabView />
      </Suspense>
    </div>
  );
}
