"use client";

import Link from "next/link";
import { useId } from "react";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card.tsx";
import { Skeleton } from "@/components/ui/skeleton.tsx";

const keyPageLink = (text: string) => (
  <Link href="/key" className="font-medium text-foreground underline underline-offset-4">
    {text}
  </Link>
);

/**
 * What the encode form knows about the user's account key: `sealed` can hide without typing anything (ADR 12),
 * `legacy` is a key issued before account keys, which the app cannot use on its own.
 */
export type AccountKeyState = "loading" | "sealed" | "legacy" | "none";

/** The key step of the encode form: whether to hide the message with the account key. */
export function HideKeyCard({
  step,
  account,
  enabled,
  onEnabledChange,
  disabled,
}: {
  step: number;
  account: AccountKeyState;
  enabled: boolean;
  onEnabledChange: (enabled: boolean) => void;
  disabled: boolean;
}) {
  const id = useId();
  const usable = account === "sealed";
  return (
    <Card>
      <CardHeader>
        <CardTitle>{step}. Stego key</CardTitle>
        <CardDescription>
          A message hidden with your key can be revealed by you, and by anyone you give the image's
          recipe to. Never hand out the key itself.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-2">
        {account === "loading" ? (
          <Skeleton className="h-9 w-56" />
        ) : (
          <label
            htmlFor={id}
            className="flex cursor-pointer items-start gap-2 text-sm has-disabled:cursor-not-allowed"
          >
            <input
              id={id}
              type="checkbox"
              className="mt-0.5 size-4 accent-primary"
              checked={usable && enabled}
              disabled={disabled || !usable}
              onChange={(event) => onEnabledChange(event.target.checked)}
            />
            <span className="flex flex-col">
              <span className="font-medium">Hide with my key</span>
              <span className="text-xs text-muted-foreground">
                Your account key is used automatically. Without a key, anyone who knows the method
                can read it.
              </span>
            </span>
          </label>
        )}
        {account === "none" && (
          <p className="text-sm text-muted-foreground">
            You have no key, so the message is hidden without one. {keyPageLink("Create a key")}
          </p>
        )}
        {account === "legacy" && (
          <p className="text-sm text-muted-foreground">
            Your key was issued before account keys, so the app cannot use it on its own.{" "}
            {keyPageLink("Rotate it")} to hide with a key.
          </p>
        )}
      </CardContent>
    </Card>
  );
}
