"use client";

import type { IssuedKey } from "@stego/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { KeyRound, Loader2, RefreshCw, ShieldOff } from "lucide-react";
import { useState } from "react";
import { useStegoKey } from "@/components/keys/key-provider.tsx";
import { KeyReveal } from "@/components/keys/key-reveal.tsx";
import { Alert } from "@/components/ui/alert.tsx";
import { Button } from "@/components/ui/button.tsx";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card.tsx";
import { Skeleton } from "@/components/ui/skeleton.tsx";
import {
  fetchKeyStatus,
  issueKey,
  KEY_STATUS_QUERY_KEY,
  revokeKey,
  rotateKey,
} from "@/lib/key-api.ts";
import { keyRequestErrorMessage } from "@/lib/key-errors.ts";
import { formatDateTime } from "@/lib/key-format.ts";

type Confirming = "rotate" | "revoke" | null;

const CONFIRM_COPY = {
  rotate: {
    title: "Rotate your key?",
    body: "The new key replaces the current one right away. Images hidden with the current key can no longer be decoded in this app, even if you still have the old key. Re-encode the ones you need before you rotate.",
    action: "Rotate key",
    pending: "Rotating…",
  },
  revoke: {
    title: "Revoke your key?",
    body: "The key stops working right away. Images hidden with it can no longer be decoded in this app. You can create a new key afterwards, but it will not open those images.",
    action: "Revoke key",
    pending: "Revoking…",
  },
} as const;

export function KeyManager() {
  const queryClient = useQueryClient();
  const { setKey, clearKey } = useStegoKey();
  const [revealed, setRevealed] = useState<{ issued: IssuedKey; heading: string } | null>(null);
  const [confirming, setConfirming] = useState<Confirming>(null);

  const status = useQuery({
    queryKey: KEY_STATUS_QUERY_KEY,
    queryFn: fetchKeyStatus,
    retry: false,
  });

  // The raw key is handed to local state and the key store inside `mutationFn`, so it never sits in
  // the mutation's `data` or in the query cache.
  function accept(issued: IssuedKey, heading: string) {
    setKey(issued.key);
    queryClient.setQueryData(KEY_STATUS_QUERY_KEY, {
      fingerprint: issued.fingerprint,
      createdAt: issued.createdAt,
      lastUsedAt: null,
    });
    setRevealed({ issued, heading });
    setConfirming(null);
  }

  const create = useMutation({
    mutationFn: async () => {
      accept(await issueKey(), "Your new key");
    },
  });
  const rotate = useMutation({
    mutationFn: async () => {
      accept(await rotateKey(), "Your rotated key");
    },
  });
  const revoke = useMutation({
    mutationFn: async () => {
      await revokeKey();
      clearKey();
      queryClient.setQueryData(KEY_STATUS_QUERY_KEY, null);
      setConfirming(null);
    },
  });

  const mutationError = create.error ?? rotate.error ?? revoke.error;
  const busy = create.isPending || rotate.isPending || revoke.isPending;

  function resetErrors() {
    create.reset();
    rotate.reset();
    revoke.reset();
  }

  if (status.isPending) {
    return (
      <div className="flex flex-col gap-4" role="status" aria-label="Loading key">
        <Skeleton className="h-40 w-full" />
      </div>
    );
  }

  if (status.isError) {
    return (
      <Alert variant="destructive" role="alert" className="flex flex-wrap items-center gap-3">
        {keyRequestErrorMessage(status.error)}
        <Button variant="outline" size="sm" onClick={() => status.refetch()}>
          Try again
        </Button>
      </Alert>
    );
  }

  const active = status.data;

  return (
    <div className="flex flex-col gap-6">
      {revealed && (
        <KeyReveal
          issued={revealed.issued}
          heading={revealed.heading}
          onDone={() => setRevealed(null)}
        />
      )}

      {mutationError && (
        <Alert variant="destructive" role="alert">
          {keyRequestErrorMessage(mutationError)}
        </Alert>
      )}

      {active ? (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <KeyRound className="size-4" />
              Active key
            </CardTitle>
            <CardDescription>
              Hide and reveal messages at positions only this key knows.
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-5">
            <dl className="grid gap-x-6 gap-y-3 text-sm sm:grid-cols-3">
              <div className="flex flex-col gap-0.5">
                <dt className="text-muted-foreground">Fingerprint</dt>
                <dd className="font-mono text-base">{active.fingerprint}</dd>
              </div>
              <div className="flex flex-col gap-0.5">
                <dt className="text-muted-foreground">Created</dt>
                <dd>{formatDateTime(active.createdAt)}</dd>
              </div>
              <div className="flex flex-col gap-0.5">
                <dt className="text-muted-foreground">Last used</dt>
                <dd>{active.lastUsedAt ? formatDateTime(active.lastUsedAt) : "Never"}</dd>
              </div>
            </dl>

            {confirming ? (
              <ConfirmPanel
                kind={confirming}
                pending={confirming === "rotate" ? rotate.isPending : revoke.isPending}
                onConfirm={() => (confirming === "rotate" ? rotate.mutate() : revoke.mutate())}
                onCancel={() => {
                  setConfirming(null);
                  resetErrors();
                }}
              />
            ) : (
              <div className="flex flex-col gap-2 sm:flex-row">
                <Button
                  variant="outline"
                  disabled={busy || revealed !== null}
                  onClick={() => {
                    resetErrors();
                    setConfirming("rotate");
                  }}
                >
                  <RefreshCw />
                  Rotate key
                </Button>
                <Button
                  variant="destructive"
                  disabled={busy || revealed !== null}
                  onClick={() => {
                    resetErrors();
                    setConfirming("revoke");
                  }}
                >
                  <ShieldOff />
                  Revoke key
                </Button>
              </div>
            )}
          </CardContent>
        </Card>
      ) : (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <KeyRound className="size-4" />
              You have no key
            </CardTitle>
            <CardDescription>
              A key is optional. With one, the bits of a message are spread over positions only
              someone holding the key can reproduce, so knowing the method is not enough to read it.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <Button
              aria-disabled={busy}
              className="w-full aria-disabled:opacity-50 sm:w-auto"
              aria-busy={create.isPending}
              onClick={() => {
                if (busy) return;
                resetErrors();
                create.mutate();
              }}
            >
              {create.isPending && <Loader2 className="animate-spin" />}
              {create.isPending ? "Creating…" : "Create key"}
            </Button>
          </CardContent>
        </Card>
      )}

      <Card size="sm">
        <CardHeader>
          <CardTitle>How keys work</CardTitle>
        </CardHeader>
        <CardContent>
          <ul className="flex list-disc flex-col gap-1.5 pl-5 text-sm text-muted-foreground">
            <li>
              Hiding with a key takes your own active key. Revealing takes the key the message was
              hidden with, so you can give your key to someone who should read your messages. A
              wrong key reads nothing.
            </li>
            <li>
              Rotating or revoking is a cutoff: images hidden with an older key cannot be decoded in
              this app afterwards, by you or by anyone you gave the key to.
            </li>
            <li>
              The app keeps your key in this tab's memory only. Reload the tab and enter it again.
            </li>
          </ul>
        </CardContent>
      </Card>
    </div>
  );
}

function ConfirmPanel({
  kind,
  pending,
  onConfirm,
  onCancel,
}: {
  kind: "rotate" | "revoke";
  pending: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const copy = CONFIRM_COPY[kind];
  return (
    <div
      role="alertdialog"
      aria-labelledby={`confirm-${kind}-title`}
      aria-describedby={`confirm-${kind}-body`}
      className="flex flex-col gap-3 rounded-lg border border-destructive/30 bg-destructive/5 p-3"
    >
      <p id={`confirm-${kind}-title`} className="font-medium">
        {copy.title}
      </p>
      <p id={`confirm-${kind}-body`} className="text-sm text-muted-foreground">
        {copy.body}
      </p>
      <div className="flex flex-col-reverse gap-2 sm:flex-row">
        {/* Cancel takes focus: the safe answer is the default one. */}
        <Button variant="outline" disabled={pending} onClick={onCancel} autoFocus>
          Cancel
        </Button>
        <Button
          variant="destructive"
          aria-disabled={pending}
          aria-busy={pending}
          className="aria-disabled:opacity-50"
          onClick={() => {
            if (!pending) onConfirm();
          }}
        >
          {pending && <Loader2 className="animate-spin" />}
          {pending ? copy.pending : copy.action}
        </Button>
      </div>
    </div>
  );
}
