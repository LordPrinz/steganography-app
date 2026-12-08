import type { ReactNode } from "react";

/**
 * Title block of a page, styled as the head of a case file: a mono eyebrow ("File 01 · Encode"), a display
 * title and a ruled line with tick marks.
 */
export function PageHeader({
  title,
  description,
  eyebrow,
}: {
  title: string;
  description?: ReactNode;
  /** Label above the title; pages in the nav pass their file number. */
  eyebrow?: string;
}) {
  return (
    <div className="flex w-full flex-col gap-2">
      {eyebrow && (
        <p className="eyebrow flex items-center gap-2">
          <span className="inline-block size-1.5 rounded-full bg-signal" aria-hidden="true" />
          {eyebrow}
        </p>
      )}
      <h1 className="font-display text-4xl leading-none tracking-tight sm:text-5xl">{title}</h1>
      {description && <p className="max-w-2xl text-muted-foreground">{description}</p>}
      <div
        aria-hidden="true"
        className="mt-2 h-2 border-b bg-[repeating-linear-gradient(90deg,var(--border)_0_1px,transparent_1px_12px)] bg-bottom bg-no-repeat [background-size:100%_6px]"
      />
    </div>
  );
}
