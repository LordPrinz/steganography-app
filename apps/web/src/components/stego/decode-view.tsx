"use client";

import {
  type DecodeOutcome,
  type DecodeRequest,
  type DecodeResult,
  type MethodSelection,
  type Operation,
  OperationAccepted,
  type StegoMethod,
} from "@stego/contracts";
import { useMutation } from "@tanstack/react-query";
import { Check, Clock, Copy, Loader2, RotateCcw } from "lucide-react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useId, useState } from "react";
import { RevealKeyCard } from "@/components/keys/key-card.tsx";
import { ImagePicker } from "@/components/stego/image-picker.tsx";
import { MethodFields } from "@/components/stego/method-fields.tsx";
import { OperationStatus } from "@/components/stego/operation-status.tsx";
import { Alert } from "@/components/ui/alert.tsx";
import { Badge } from "@/components/ui/badge.tsx";
import { Button } from "@/components/ui/button.tsx";
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card.tsx";
import { Input } from "@/components/ui/input.tsx";
import { Label } from "@/components/ui/label.tsx";
import { Skeleton } from "@/components/ui/skeleton.tsx";
import { formatCountdown, useCooldown } from "@/hooks/use-cooldown.ts";
import { useKeyDraft } from "@/hooks/use-key-draft.ts";
import { useOperation } from "@/hooks/use-operation.ts";
import { usePickedImage } from "@/hooks/use-picked-image.ts";
import { ApiRequestError, apiPost } from "@/lib/api.ts";
import { keyRefusalMessage } from "@/lib/key-errors.ts";
import { defaultSelection, METHOD_IDS, METHOD_INFO, selectionError } from "@/lib/methods.ts";
import { requestErrorMessage } from "@/lib/operation-errors.ts";
import { MALFORMED_RECEIPT_MESSAGE, parseReceiptInput } from "@/lib/receipt.ts";
import { cn } from "@/lib/utils.ts";

export function DecodeView() {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const operationId = searchParams.get("operation");
  const imageId = searchParams.get("image");

  if (operationId) {
    return (
      <DecodeResultView
        operationId={operationId}
        onReset={(sourceId) =>
          router.replace(sourceId ? `${pathname}?image=${sourceId}` : pathname, { scroll: false })
        }
      />
    );
  }
  return (
    <DecodeForm
      key={imageId ?? ""}
      initialImageId={imageId}
      onAccepted={(id) => router.replace(`${pathname}?operation=${id}`, { scroll: false })}
    />
  );
}

type Mode = "auto" | "manual";

function DecodeForm({
  initialImageId,
  onAccepted,
}: {
  initialImageId: string | null;
  onAccepted: (id: string) => void;
}) {
  const { image, setImage, loading, notFound } = usePickedImage(initialImageId);

  const [mode, setMode] = useState<Mode>("auto");
  const modeName = useId();
  const [selections, setSelections] = useState<Partial<Record<StegoMethod, MethodSelection>>>({});
  const cooldown = useCooldown();
  const keyDraft = useKeyDraft();
  const [receiptText, setReceiptText] = useState("");
  const receiptInput = parseReceiptInput(receiptText);
  const receiptId = useId();

  const submit = useMutation({
    mutationFn: (body: DecodeRequest) =>
      apiPost("/api/v1/operations/decode", body, OperationAccepted),
    onSuccess: (accepted) => onAccepted(accepted.id),
    onError: (error) => {
      if (error instanceof ApiRequestError && error.status === 429) {
        cooldown.start(error.retryAfterSeconds ?? 5);
      }
    },
  });

  const chosen = METHOD_IDS.flatMap((m) => {
    const s = selections[m];
    return s ? [s] : [];
  });
  const methodsValid =
    mode === "auto" || (chosen.length > 0 && chosen.every((s) => selectionError(s) === null));
  const keyRefused = keyRefusalMessage(submit.error);
  const canSubmit =
    image !== null &&
    methodsValid &&
    !keyDraft.blocked &&
    receiptInput.status !== "malformed" &&
    !submit.isPending &&
    cooldown.secondsLeft === 0;

  function toggle(id: StegoMethod, on: boolean) {
    submit.reset();
    setSelections((s) => {
      const next = { ...s };
      if (on) next[id] = defaultSelection(id);
      else delete next[id];
      return next;
    });
  }

  function onSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (!canSubmit || !image) return;
    submit.mutate({
      imageId: image.id,
      method:
        mode === "auto" ? "auto" : chosen.length === 1 ? (chosen[0] as MethodSelection) : chosen,
      ...(keyDraft.key && { key: keyDraft.key }),
      ...(receiptInput.status === "valid" && { receipt: receiptInput.receipt }),
    });
  }

  return (
    <form onSubmit={onSubmit} className="flex flex-col gap-6">
      <Card>
        <CardHeader>
          <CardTitle>1. Stego image</CardTitle>
          <CardDescription>The image that may hold a message.</CardDescription>
        </CardHeader>
        <CardContent>
          {loading ? (
            <Skeleton className="h-28 w-full" />
          ) : (
            <>
              {notFound && (
                <Alert className="mb-4">The linked image was not found; choose another.</Alert>
              )}
              <ImagePicker
                value={image}
                onChange={(img) => {
                  submit.reset();
                  setImage(img);
                }}
                disabled={submit.isPending}
              />
            </>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>2. Method</CardTitle>
          <CardDescription>
            Auto tries every method with default parameters and no error correction. Choose methods
            to match other parameters or a code used when hiding.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <fieldset className="grid gap-2 sm:grid-cols-2">
            <legend className="sr-only">Detection mode</legend>
            <ModeOption
              name={modeName}
              checked={mode === "auto"}
              onSelect={() => setMode("auto")}
              title="Auto"
              description="Try LSB, DCT and DWT with their defaults."
              disabled={submit.isPending}
            />
            <ModeOption
              name={modeName}
              checked={mode === "manual"}
              onSelect={() => setMode("manual")}
              title="Choose methods"
              description="Up to three, each with its own parameters."
              disabled={submit.isPending}
            />
          </fieldset>
          {mode === "manual" && (
            <div className="flex flex-col gap-3">
              {METHOD_IDS.map((m) => (
                <MethodToggle
                  key={m}
                  method={m}
                  selection={selections[m]}
                  disabled={submit.isPending}
                  onToggle={(on) => toggle(m, on)}
                  onChange={(s) => {
                    submit.reset();
                    setSelections((prev) => ({ ...prev, [m]: s }));
                  }}
                />
              ))}
              {chosen.length === 0 && (
                <p className="text-sm text-muted-foreground">Pick at least one method.</p>
              )}
            </div>
          )}
        </CardContent>
      </Card>

      <RevealKeyCard
        step={3}
        draft={keyDraft}
        error={keyRefused}
        disabled={submit.isPending}
        onEdit={submit.reset}
      />

      <Card>
        <CardHeader>
          <CardTitle>4. Receipt</CardTitle>
          <CardDescription>
            Optional. Paste the receipt from an encode to reveal a copy of the image that this app
            did not store, or an image someone else hid (with their key above). Without it, your
            account key finds the placement of your own images on its own.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-1.5">
          <Label htmlFor={receiptId}>
            Receipt <span className="font-normal text-muted-foreground">(optional)</span>
          </Label>
          <Input
            id={receiptId}
            name="receipt"
            value={receiptText}
            onChange={(event) => {
              submit.reset();
              setReceiptText(event.target.value);
            }}
            placeholder="rc_…"
            autoComplete="off"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            readOnly={submit.isPending}
            aria-invalid={receiptInput.status === "malformed"}
            aria-describedby={
              receiptInput.status === "malformed" ? `${receiptId}-error` : undefined
            }
            className="font-mono text-sm tracking-tight"
          />
          {receiptInput.status === "malformed" && (
            <p id={`${receiptId}-error`} className="text-sm text-destructive">
              {MALFORMED_RECEIPT_MESSAGE}
            </p>
          )}
        </CardContent>
      </Card>

      {submit.isError && !keyRefused && (
        <Alert variant="destructive" role="alert">
          {requestErrorMessage(submit.error)}
        </Alert>
      )}

      <div className="flex items-center gap-3">
        <Button type="submit" disabled={!canSubmit}>
          {submit.isPending && <Loader2 className="animate-spin" />}
          {cooldown.secondsLeft > 0
            ? `Try again in ${formatCountdown(cooldown.secondsLeft)}`
            : submit.isPending
              ? "Submitting…"
              : "Reveal message"}
        </Button>
        {!image && <span className="text-sm text-muted-foreground">Choose an image first.</span>}
      </div>
    </form>
  );
}

function ModeOption({
  name,
  checked,
  onSelect,
  title,
  description,
  disabled,
}: {
  name: string;
  checked: boolean;
  onSelect: () => void;
  title: string;
  description: string;
  disabled?: boolean;
}) {
  return (
    <label
      className={cn(
        "flex cursor-pointer flex-col items-start gap-0.5 rounded-lg border px-3 py-2 text-sm transition-colors hover:bg-muted/50 has-focus-visible:ring-3 has-focus-visible:ring-ring/50 has-disabled:cursor-not-allowed has-disabled:opacity-50",
        checked && "border-primary bg-primary/5",
      )}
    >
      <input
        type="radio"
        name={name}
        className="sr-only"
        checked={checked}
        disabled={disabled}
        onChange={onSelect}
      />
      <span className="font-medium">{title}</span>
      <span className="text-xs text-muted-foreground">{description}</span>
    </label>
  );
}

function MethodToggle({
  method,
  selection,
  disabled,
  onToggle,
  onChange,
}: {
  method: StegoMethod;
  selection: MethodSelection | undefined;
  disabled?: boolean;
  onToggle: (on: boolean) => void;
  onChange: (s: MethodSelection) => void;
}) {
  const id = useId();
  return (
    <div className="flex flex-col gap-3 rounded-lg border p-3">
      <label htmlFor={id} className="flex cursor-pointer items-start gap-2 text-sm">
        <input
          id={id}
          type="checkbox"
          className="mt-0.5 size-4 accent-primary"
          checked={selection !== undefined}
          disabled={disabled}
          onChange={(e) => onToggle(e.target.checked)}
        />
        <span className="flex flex-col">
          <span className="font-medium">{METHOD_INFO[method].label}</span>
          <span className="text-xs text-muted-foreground">{METHOD_INFO[method].description}</span>
        </span>
      </label>
      {selection && <MethodFields value={selection} onChange={onChange} disabled={disabled} />}
    </div>
  );
}

function DecodeResultView({
  operationId,
  onReset,
}: {
  operationId: string;
  onReset: (sourceImageId: string | null) => void;
}) {
  const { data: operation, error } = useOperation(operationId);

  return (
    <div className="flex flex-col gap-6">
      <Card>
        <CardHeader>
          <CardTitle>Detection</CardTitle>
          <CardDescription>
            Method: {operation ? methodLabel(operation.method) : "…"}
          </CardDescription>
          <CardAction>
            <Button
              variant="outline"
              size="sm"
              onClick={() => onReset(operation?.sourceImageId ?? null)}
            >
              <RotateCcw />
              New decode
            </Button>
          </CardAction>
        </CardHeader>
        <CardContent>
          <OperationStatus operation={operation} error={error} />
        </CardContent>
      </Card>
      {operation?.status === "succeeded" && operation.result?.kind === "decode" && (
        <DecodeOutcomeView operation={operation} result={operation.result} />
      )}
      {operation && operation.type !== "decode" && (
        <Alert variant="destructive">This operation is not a decode.</Alert>
      )}
    </div>
  );
}

function methodLabel(method: Operation["method"]): string {
  return method === "auto" ? "Auto (every method)" : METHOD_INFO[method].label;
}

const OUTCOME: Record<
  DecodeOutcome,
  { label: string; variant: "default" | "secondary" | "destructive" | "outline" }
> = {
  found: { label: "Found", variant: "default" },
  "no-message": { label: "No message", variant: "secondary" },
  corrupted: { label: "Corrupted", variant: "destructive" },
  "method-mismatch": { label: "Other method", variant: "outline" },
};

function DecodeOutcomeView({ operation, result }: { operation: Operation; result: DecodeResult }) {
  const found = result.found.length > 0 ? result.found : result.detected ? [result.detected] : [];
  const totalMs = result.attempts.reduce((sum, a) => sum + a.decodeMs, 0);
  const totalBits = result.attempts.reduce((sum, a) => sum + a.bitsRead, 0);

  return (
    <>
      <Card>
        <CardHeader>
          <CardTitle>
            {found.length === 0
              ? "No message found"
              : found.length === 1
                ? "Message found"
                : `${found.length} messages found`}
          </CardTitle>
          <CardDescription>
            {found.length === 0
              ? "None of the methods tried found a valid frame. The image may be clean, or hidden with other parameters."
              : "Shown only for a short while; it is never stored."}
          </CardDescription>
        </CardHeader>
        {found.length > 0 && (
          <CardContent className="flex flex-col gap-4">
            {found.map((method) => (
              <RevealedMessage
                key={method}
                method={method}
                message={operation.revealed?.[method] ?? null}
              />
            ))}
          </CardContent>
        )}
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Analysis</CardTitle>
          <CardDescription>What each method read from the image.</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <dl className="grid grid-cols-2 gap-4 text-sm sm:grid-cols-4">
            <Param
              label="Detected method"
              value={result.detected ? METHOD_INFO[result.detected].label : "None"}
            />
            <Param label="Bits read" value={totalBits.toLocaleString()} />
            <Param
              label="Capacity"
              value={
                result.detected
                  ? `${(result.attempts.find((a) => a.method === result.detected)?.capacityBytes ?? 0).toLocaleString()} B`
                  : "—"
              }
            />
            <Param label="Time" value={`${totalMs.toFixed(0)} ms`} />
          </dl>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="text-left text-xs text-muted-foreground">
                <tr>
                  <th className="py-1 font-medium">Method</th>
                  <th className="py-1 font-medium">Outcome</th>
                  <th className="py-1 text-right font-medium">Message</th>
                  <th className="py-1 text-right font-medium">Bits read</th>
                  <th className="py-1 text-right font-medium">Capacity</th>
                  <th className="py-1 text-right font-medium">Time</th>
                </tr>
              </thead>
              <tbody className="tabular-nums">
                {result.attempts.map((a) => (
                  <tr key={a.method} className="border-t">
                    <td className="py-1.5">{METHOD_INFO[a.method].label}</td>
                    <td className="py-1.5">
                      <Badge variant={OUTCOME[a.outcome].variant}>{OUTCOME[a.outcome].label}</Badge>
                    </td>
                    <td className="py-1.5 text-right">
                      {a.messageBytes === null ? "—" : `${a.messageBytes} B`}
                    </td>
                    <td className="py-1.5 text-right">{a.bitsRead.toLocaleString()}</td>
                    <td className="py-1.5 text-right">{a.capacityBytes.toLocaleString()} B</td>
                    <td className="py-1.5 text-right">{a.decodeMs.toFixed(1)} ms</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </CardContent>
      </Card>
    </>
  );
}

function RevealedMessage({ method, message }: { method: StegoMethod; message: string | null }) {
  const [copied, setCopied] = useState(false);

  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center justify-between gap-2">
        <Badge variant="secondary">{METHOD_INFO[method].label}</Badge>
        {message !== null && (
          <Button
            variant="ghost"
            size="xs"
            onClick={async () => {
              await navigator.clipboard.writeText(message).catch(() => undefined);
              setCopied(true);
              setTimeout(() => setCopied(false), 1500);
            }}
          >
            {copied ? <Check /> : <Copy />}
            {copied ? "Copied" : "Copy"}
          </Button>
        )}
      </div>
      {message !== null ? (
        <pre className="max-h-64 overflow-auto rounded-lg border bg-muted/40 p-3 font-mono text-sm break-words whitespace-pre-wrap">
          {message}
        </pre>
      ) : (
        <p className="flex items-center gap-2 rounded-lg border border-dashed p-3 text-sm text-muted-foreground">
          <Clock className="size-4 shrink-0" />
          The revealed message has expired; it is kept only briefly and never stored. Decode the
          image again to read it.
        </p>
      )}
    </div>
  );
}

function Param({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex flex-col gap-0.5">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="font-medium tabular-nums">{value}</dd>
    </div>
  );
}
