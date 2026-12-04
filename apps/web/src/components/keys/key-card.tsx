"use client";

import Link from "next/link";
import { KeyField } from "@/components/keys/key-field.tsx";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card.tsx";
import type { useKeyDraft } from "@/hooks/use-key-draft.ts";

/** The optional key step of the encode and decode forms. */
export function KeyCard({
  step,
  draft,
  error,
  disabled,
  onEdit,
  verb,
}: {
  step: number;
  draft: ReturnType<typeof useKeyDraft>;
  /** The API's refusal of the key sent last time, shown under the field. */
  error: string | null;
  disabled: boolean;
  /** Called when the user edits the key, so an old refusal can be cleared. */
  onEdit: () => void;
  verb: "hide" | "reveal";
}) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>{step}. Stego key</CardTitle>
        <CardDescription>
          Optional. Use your key to {verb} a message that only you can{" "}
          {verb === "hide" ? "read" : "find"}.{" "}
          <Link href="/key" className="font-medium text-foreground underline underline-offset-4">
            Manage your key
          </Link>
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
          hint={
            verb === "hide"
              ? "Leave empty to hide the message without a key."
              : "Needed only if the message was hidden with a key. A message hidden with an older key cannot be revealed."
          }
        />
      </CardContent>
    </Card>
  );
}
