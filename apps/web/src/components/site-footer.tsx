import { ApiStatus } from "@/components/api-status.tsx";
import { LogoMark } from "@/components/brand/logo-mark.tsx";

export function SiteFooter() {
  return (
    <footer className="border-t bg-background/70 backdrop-blur">
      <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-x-6 gap-y-3 px-4 py-5 text-sm text-muted-foreground">
        <div className="flex items-center gap-3">
          <LogoMark className="size-4 text-foreground" />
          <p>Piotr Hejmo, Daniel Kowalski, Oskar Płaziński</p>
        </div>
        <p className="eyebrow hidden md:block" aria-hidden="true">
          — end of file —
        </p>
        <ApiStatus />
      </div>
    </footer>
  );
}
