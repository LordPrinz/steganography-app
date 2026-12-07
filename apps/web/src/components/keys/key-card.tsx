"use client";

import Link from "next/link";
import { useId } from "react";
import { KeyField } from "@/components/keys/key-field.tsx";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card.tsx";
import type { useKeyDraft } from "@/hooks/use-key-draft.ts";

const manageLink = (
  <Link href="/key" className="font-medium text-foreground underline underline-offset-4">
    Manage your key
  </Link>
);

/** The key step of the encode form: a checkbox decides whether the message is hidden with the user's key. */
export function HideKeyCard({
  step,
  draft,
  enabled,
  onEnabledChange,
  error,
  disabled,
  onEdit,
}: {
  step: number;
  draft: ReturnType<typeof useKeyDraft>;
  enabled: boolean;
  onEnabledChange: (enabled: boolean) => void;
  /** The API's refusal of the key sent last time, shown under the field. */
  error: string | null;
  disabled: boolean;
  /** Called when the user edits the key or the checkbox, so an old refusal can be cleared. */
  onEdit: () => void;
}) {
  const id = useId();
  return (
    <Card>
      <CardHeader>
        <CardTitle>{step}. Stego key</CardTitle>
        <CardDescription>
          A message hidden with your key can be revealed only by someone who has that key.{" "}
          {manageLink}
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <label htmlFor={id} className="flex cursor-pointer items-start gap-2 text-sm">
          <input
            id={id}
            type="checkbox"
            className="mt-0.5 size-4 accent-primary"
            checked={enabled}
            disabled={disabled}
            onChange={(event) => {
              onEdit();
              onEnabledChange(event.target.checked);
            }}
          />
          <span className="flex flex-col">
            <span className="font-medium">Hide with my key</span>
            <span className="text-xs text-muted-foreground">
              Without a key, anyone who knows the method can read it.
            </span>
          </span>
        </label>
        {enabled && (
          <KeyField
            value={draft.value}
            onChange={(value) => {
              onEdit();
              draft.setValue(value);
            }}
            onBlur={draft.markTouched}
            error={error ?? draft.formatError}
            readOnly={disabled}
            optional={false}
            hint={
              draft.input.status === "empty"
                ? "Enter your key, or untick the box to hide the message without one."
                : "Your own active key. Share it with whoever should read the message."
            }
          />
        )}
      </CardContent>
    </Card>
  );
}

/** The optional key step of the decode form: any issued key works, not only the user's own. */
export function RevealKeyCard({
  step,
  draft,
  error,
  disabled,
  onEdit,
}: {
  step: number;
  draft: ReturnType<typeof useKeyDraft>;
  /** The API's refusal of the key sent last time, shown under the field. */
  error: string | null;
  disabled: boolean;
  /** Called when the user edits the key, so an old refusal can be cleared. */
  onEdit: () => void;
}) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>{step}. Stego key</CardTitle>
        <CardDescription>
          Optional. Enter the key the message was hidden with: yours or one someone gave you.{" "}
          {manageLink}
        </CardDescription>
      </CardHeader>
      <CardContent>
        <KeyField
          value={draft.value}
          onChange={(value) => {
            onEdit();
            draft.setValue(value);
          }}
          onBlur={draft.markTouched}
          error={error ?? draft.formatError}
          readOnly={disabled}
          hint="Needed only if the message was hidden with a key. A key that has been rotated or revoked no longer reveals anything."
        />
      </CardContent>
    </Card>
  );
}
