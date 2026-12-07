import type { Metadata } from "next";
import { KeyManager } from "@/components/keys/key-manager.tsx";
import { PageHeader } from "@/components/page-header.tsx";
import { fileNumber, NAV_ITEMS } from "@/lib/nav.ts";

export const metadata: Metadata = { title: "Key" };

const item = NAV_ITEMS.find((i) => i.href === "/key");

export default function KeyPage() {
  return (
    <div className="mx-auto flex w-full max-w-2xl flex-col gap-6">
      <PageHeader
        eyebrow={`File ${fileNumber("/key")} · Stego key`}
        title="Stego key"
        description={item?.description}
      />
      <KeyManager />
    </div>
  );
}
