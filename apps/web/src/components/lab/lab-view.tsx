"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { ExperimentView } from "@/components/lab/experiment-result.tsx";
import { LabBuilder } from "@/components/lab/lab-builder.tsx";

/** `/lab` builds an experiment; `/lab?experiment=<id>` follows and shows one. */
export function LabView() {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const experimentId = searchParams.get("experiment");
  const imageId = searchParams.get("image");

  function show(id: string | null) {
    router.replace(id ? `${pathname}?experiment=${id}` : pathname, { scroll: false });
  }

  return experimentId ? (
    <ExperimentView key={experimentId} id={experimentId} onReset={() => show(null)} />
  ) : (
    <LabBuilder key={imageId ?? ""} initialImageId={imageId} onAccepted={show} />
  );
}
