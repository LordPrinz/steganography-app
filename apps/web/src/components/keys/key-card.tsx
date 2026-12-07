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
        <CardTitle>{step}. Legacy key</CardTitle>
        <CardDescription>
          Optional. Your account key is used automatically, so you can leave this empty. Type a key
          only for an image {verb === "hide" ? "you want to hide with" : "hidden with"} a key issued
          before account keys.{" "}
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
          label="Legacy key"
          hint={
            verb === "hide"
              ? "Leave empty to use your account key (or no key, if you have none)."
              : "Leave empty to use your account key. Images hidden with older versions of it still decode."
          }
        />
      </CardContent>
    </Card>
  );
}
