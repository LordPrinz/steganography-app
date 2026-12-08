"use client";

import type { IssuedKey, KeyVersion } from "@stego/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { KeyRound, Loader2, RefreshCw, ShieldOff } from "lucide-react";
import { useState } from "react";
import { useStegoKey } from "@/components/keys/key-provider.tsx";
import { KeyReveal } from "@/components/keys/key-reveal.tsx";
import { Alert } from "@/components/ui/alert.tsx";
import { Badge } from "@/components/ui/badge.tsx";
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
  fetchKeyVersions,
  issueKey,
  KEY_STATUS_QUERY_KEY,
  KEY_VERSIONS_QUERY_KEY,
  revokeKey,
  rotateKey,
} from "@/lib/key-api.ts";
import { keyRequestErrorMessage } from "@/lib/key-errors.ts";
import { formatDateTime, keyVersionLabel } from "@/lib/key-format.ts";

type Confirming = "rotate" | "revoke" | null;

const CONFIRM_COPY = {
  rotate: {
    title: "Rotate your key?",
    body: "A new key version replaces the current one for new images. Images hidden with older versions keep decoding automatically.",
    action: "Rotate key",
    pending: "Rotating…",
  },
  revoke: {
    title: "Revoke your key?",
    body: "This is a hard cutoff. Every version of your key stops working, so no image you hid with any of them can be decoded in this app any more. A new key will not open those images.",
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
    void queryClient.invalidateQueries({ queryKey: KEY_VERSIONS_QUERY_KEY });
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
      void queryClient.invalidateQueries({ queryKey: KEY_VERSIONS_QUERY_KEY });
      setConfirming(null);
    },
  });

  const versions = useQuery({
    queryKey: KEY_VERSIONS_QUERY_KEY,
    queryFn: fetchKeyVersions,
    retry: false,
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
              A key is optional. With one, the bits of a message are spread over positions only the
              key can reproduce, so knowing the method is not enough to read the message.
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

      {versions.data && versions.data.length > 0 && (
        <Card size="sm">
          <CardHeader>
            <CardTitle>Key versions</CardTitle>
            <CardDescription>
              Each rotation adds a version; older ones stay readable.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <ul className="flex flex-col divide-y">
              {versions.data.map((version) => (
                <VersionRow key={version.id} version={version} />
              ))}
            </ul>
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
              Your account key is used automatically to hide and reveal messages. You do not type
              it.
            </li>
            <li>
              Rotating adds a new version. Images hidden with older versions keep decoding
              automatically.
            </li>
            <li>
              To let someone else read an image you hid, give them your raw key and the encode's
              receipt. They paste both on the Decode page.
            </li>
            <li>
              Revoking is a hard cutoff: no image hidden with any version can be decoded in this app
              afterwards, by you or by anyone you gave the key to.
            </li>
            <li>
              The raw key is shown once and kept in this tab's memory only. Save it if you want to
              share images, or to read images hidden before account keys existed.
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

const STATUS_VARIANT = {
  active: "default",
  retired: "secondary",
  revoked: "destructive",
} as const;

function VersionRow({ version }: { version: KeyVersion }) {
  return (
    <li className="flex flex-col gap-1 py-2.5 first:pt-0 last:pb-0">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="font-mono text-sm">{version.fingerprint}</span>
        <Badge variant={STATUS_VARIANT[version.status]}>{keyVersionLabel(version.status)}</Badge>
        <span className="text-xs text-muted-foreground sm:ml-auto">
          Created {formatDateTime(version.createdAt)} · Last used{" "}
          {version.lastUsedAt ? formatDateTime(version.lastUsedAt) : "never"}
        </span>
      </div>
      {version.status === "active" && !version.sealed && (
        <p className="text-xs text-muted-foreground">
          Legacy key: it works only when you type it in. Rotate it to get an account key that is
          used automatically.
        </p>
      )}
    </li>
  );
}
