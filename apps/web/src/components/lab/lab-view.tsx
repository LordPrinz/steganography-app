"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { z } from "zod";
import { ExperimentView } from "@/components/lab/experiment-result.tsx";
import { LabBuilder } from "@/components/lab/lab-builder.tsx";

/** A search param that is a UUID, or null: anything else falls back to the builder. */
function uuidParam(value: string | null): string | null {
  const parsed = z.uuid().safeParse(value);
  return parsed.success ? parsed.data : null;
}

/** `/lab` builds an experiment; `/lab?experiment=<id>` follows and shows one. */
export function LabView() {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const experimentId = uuidParam(searchParams.get("experiment"));
  const imageId = uuidParam(searchParams.get("image"));

  function show(id: string | null) {
    router.replace(id ? `${pathname}?experiment=${id}` : pathname, { scroll: false });
  }

  return experimentId ? (
    <ExperimentView key={experimentId} id={experimentId} onReset={() => show(null)} />
  ) : (
    <LabBuilder key={imageId ?? ""} initialImageId={imageId} onAccepted={show} />
  );
}
