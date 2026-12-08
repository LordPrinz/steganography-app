import type { ReactNode } from "react";
import { BitPlane } from "@/components/brand/bit-plane.tsx";

/** Sign-in and sign-up: a clearance check, with the form beside a sealed panel on wide screens. */
export default function AuthLayout({ children }: { children: ReactNode }) {
  return (
    <div className="grid items-center gap-10 sm:pt-8 lg:grid-cols-2">
      <aside className="hidden flex-col gap-6 lg:flex" aria-hidden="true">
        <span className="stamp self-start">Clearance required</span>
        <p className="font-display text-5xl leading-[0.95] tracking-tight">
          Only the holder of the key <span className="text-signal italic">can read it back.</span>
        </p>
        <p className="max-w-md text-muted-foreground">
          Your stego key decides where the bits go. Sign in to hide messages, reveal them and keep a
          record of every run.
        </p>
        <BitPlane rows={5} seed={7} className="max-w-md opacity-80" />
      </aside>
      <div className="flex justify-center lg:justify-end">{children}</div>
    </div>
  );
}
