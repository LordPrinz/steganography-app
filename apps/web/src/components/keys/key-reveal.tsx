"use client";

import type { IssuedKey } from "@stego/contracts";
import { Check, Copy, TriangleAlert } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { Alert } from "@/components/ui/alert.tsx";
import { Button } from "@/components/ui/button.tsx";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card.tsx";

type CopyState = "idle" | "copied" | "failed";

/**
 * The one moment a raw key is on screen (ADR 10). It stays until the user says they saved it, and the
 * browser warns before the tab closes while it is open.
 */
export function KeyReveal({
  issued,
  heading,
  onDone,
}: {
  issued: IssuedKey;
  heading: string;
  onDone: () => void;
}) {
  const headingRef = useRef<HTMLHeadingElement>(null);
  const keyRef = useRef<HTMLElement>(null);
  const checkboxId = useId();
  const [saved, setSaved] = useState(false);
  const [copy, setCopy] = useState<CopyState>("idle");

  useEffect(() => {
    headingRef.current?.focus();
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, []);

  useEffect(() => {
    if (copy === "idle") return;
    const timer = setTimeout(() => setCopy("idle"), 2500);
    return () => clearTimeout(timer);
  }, [copy]);

  async function copyKey() {
    try {
      await navigator.clipboard.writeText(issued.key);
      setCopy("copied");
    } catch {
      // Clipboard blocked (insecure origin, permissions): select the key so Ctrl+C works.
      const node = keyRef.current;
      if (node) window.getSelection()?.selectAllChildren(node);
      setCopy("failed");
    }
  }

  return (
    <Card
      className="ring-2 ring-foreground/25"
      role="region"
      aria-labelledby={`${checkboxId}-title`}
    >
      <CardHeader>
        <CardTitle>
          <h2 id={`${checkboxId}-title`} ref={headingRef} tabIndex={-1} className="outline-none">
            {heading}
          </h2>
        </CardTitle>
        <CardDescription>
          This is the only time the key is shown. We keep a fingerprint, not the key, so a lost key
          cannot be recovered.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <div className="flex flex-col gap-2">
          <code
            ref={keyRef}
            data-testid="revealed-key"
            className="block rounded-lg border bg-muted px-3 py-3 font-mono text-sm leading-relaxed break-all select-all"
          >
            {issued.key}
          </code>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <Button type="button" variant="outline" onClick={copyKey}>
              {copy === "copied" ? <Check /> : <Copy />}
              {copy === "copied" ? "Copied" : "Copy key"}
            </Button>
            <span className="text-sm text-muted-foreground">
              Fingerprint <span className="font-mono text-foreground">{issued.fingerprint}</span>
            </span>
            <span role="status" className="text-sm text-muted-foreground">
              {copy === "failed" && "Could not copy. The key is selected: press Ctrl+C or Cmd+C."}
            </span>
          </div>
        </div>

        <Alert className="flex items-start gap-2">
          <TriangleAlert className="mt-0.5 size-4 shrink-0" />
          <span>
            Store it in a password manager. The app keeps it in this tab's memory only, so you will
            need it again after closing or reloading the tab.
          </span>
        </Alert>

        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <label htmlFor={checkboxId} className="flex items-center gap-2.5 text-sm select-none">
            <input
              id={checkboxId}
              type="checkbox"
              checked={saved}
              onChange={(event) => setSaved(event.target.checked)}
              className="size-4 shrink-0 accent-primary"
            />
            I have saved this key
          </label>
          <Button type="button" disabled={!saved} onClick={onDone}>
            Done
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}
