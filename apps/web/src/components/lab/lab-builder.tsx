"use client";

import {
  DEFAULT_SCENARIOS,
  EXPERIMENT_MAX_PIXELS,
  type ExperimentRequest,
  MAX_EXPERIMENT_VARIANTS,
  type MethodSelection,
  OperationAccepted,
} from "@stego/contracts";
import { useMutation } from "@tanstack/react-query";
import { FlaskConical, Loader2 } from "lucide-react";
import { useId, useMemo, useState } from "react";
import { ScenarioBuilder } from "@/components/lab/scenario-builder.tsx";
import { CapacityMeter } from "@/components/stego/capacity-meter.tsx";
import { ImagePicker } from "@/components/stego/image-picker.tsx";
import { MethodFields } from "@/components/stego/method-fields.tsx";
import { Alert } from "@/components/ui/alert.tsx";
import { Button } from "@/components/ui/button.tsx";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card.tsx";
import { Label } from "@/components/ui/label.tsx";
import { Skeleton } from "@/components/ui/skeleton.tsx";
import { Textarea } from "@/components/ui/textarea.tsx";
import { formatCountdown, useCooldown } from "@/hooks/use-cooldown.ts";
import { usePickedImage } from "@/hooks/use-picked-image.ts";
import { ApiRequestError, apiPost } from "@/lib/api.ts";
import { capacityBytes, messageBytes } from "@/lib/capacity.ts";
import {
  buildExperimentRequest,
  buildScenarios,
  defaultDraft,
  imageRefusal,
  modeACapacity,
  type ScenarioDraft,
  variantCount,
} from "@/lib/lab-scenarios.ts";
import { defaultSelection, METHOD_IDS, METHOD_INFO } from "@/lib/methods.ts";
import { requestErrorMessage } from "@/lib/operation-errors.ts";
import { formatSelection } from "@/lib/operation-format.ts";
import { cn } from "@/lib/utils.ts";

type Mode = "A" | "B";

const MODES: Record<Mode, { title: string; body: string }> = {
  A: {
    title: "Compare methods",
    body: `Runs LSB, DCT and DWT with their default settings through the same standard set of ${DEFAULT_SCENARIOS.length} attacks. The quickest way to see which one holds up.`,
  },
  B: {
    title: "Tune one method",
    body: "Runs a single method with the parameters and error correction you choose, against attacks you build yourself, chains included.",
  },
};

/** The scenario builder: image, mode, message and attacks, then one request. */
export function LabBuilder({
  initialImageId,
  onAccepted,
}: {
  initialImageId: string | null;
  onAccepted: (id: string) => void;
}) {
  const modeId = useId();
  const messageId = useId();
  const { image, setImage, loading, notFound } = usePickedImage(initialImageId);
  const [mode, setMode] = useState<Mode>("A");
  const [message, setMessage] = useState("");
  const [method, setMethod] = useState<MethodSelection>(() => defaultSelection("dct-koch-zhao"));
  const [draft, setDraft] = useState<ScenarioDraft>(defaultDraft);
  const cooldown = useCooldown();

  const submit = useMutation({
    mutationFn: (body: ExperimentRequest) =>
      apiPost("/api/v1/experiments", body, OperationAccepted),
    onSuccess: (accepted) => onAccepted(accepted.id),
    onError: (error) => {
      if (error instanceof ApiRequestError && error.status === 429) {
        cooldown.start(error.retryAfterSeconds ?? 5);
      }
    },
  });

  const built = useMemo(() => buildScenarios(draft), [draft]);
  const refusal = image ? imageRefusal(image) : null;
  const used = messageBytes(message);

  // The message has to fit every method the experiment embeds with.
  const capacity = image
    ? mode === "A"
      ? modeACapacity(image.width, image.height)
      : { capacity: capacityBytes(image.width, image.height, method), method: method.id }
    : null;

  const request = image
    ? buildExperimentRequest(
        mode === "A"
          ? { mode, imageId: image.id, message }
          : { mode, imageId: image.id, message, method, scenarios: draft },
      )
    : null;
  // The scenario builder announces its own errors; this is for the rest, so nothing is read out twice.
  const otherError =
    request && !request.ok && message.length > 0 && mode === "B"
      ? request.errors.find((e) => !built.errors.includes(e))
      : undefined;
  const variants = mode === "A" ? variantCount("A", 0) : built.scenarios.length;
  const tooMany = variants > MAX_EXPERIMENT_VARIANTS;
  // `capacityBytes` already takes ECC overhead, the frame and the codec's message cap into account.
  const fits = capacity !== null && used <= capacity.capacity;
  const canSubmit =
    request?.ok === true &&
    refusal === null &&
    fits &&
    !tooMany &&
    !submit.isPending &&
    cooldown.secondsLeft === 0;

  function touch<T>(set: (value: T) => void) {
    return (value: T) => {
      submit.reset();
      set(value);
    };
  }

  function onSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (canSubmit && request?.ok) submit.mutate(request.request);
  }

  return (
    <form onSubmit={onSubmit} className="flex flex-col gap-6">
      <Card>
        <CardHeader>
          <CardTitle>1. Cover image</CardTitle>
          <CardDescription>
            The image the message is hidden in, then attacked. Up to about{" "}
            {Math.round(EXPERIMENT_MAX_PIXELS / 1_000_000)} megapixel.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          {loading ? (
            <Skeleton className="h-28 w-full" />
          ) : (
            <>
              {notFound && <Alert>The linked image was not found; choose another.</Alert>}
              <ImagePicker value={image} onChange={touch(setImage)} disabled={submit.isPending} />
              {refusal && (
                <Alert variant="destructive" role="alert">
                  {refusal} Choose another image.
                </Alert>
              )}
            </>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>2. What to compare</CardTitle>
          <CardDescription>Pick how the experiment is set up.</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-6">
          <fieldset className="grid gap-3 md:grid-cols-2">
            <legend className="sr-only">Experiment mode</legend>
            {(Object.keys(MODES) as Mode[]).map((m) => (
              <label
                key={m}
                htmlFor={`${modeId}-${m}`}
                className={cn(
                  "flex cursor-pointer flex-col gap-1 rounded-xl border p-4 transition-colors has-checked:border-primary has-checked:bg-muted has-focus-visible:ring-3 has-focus-visible:ring-ring/50",
                  submit.isPending && "pointer-events-none opacity-60",
                )}
              >
                <span className="flex items-center gap-2 text-sm font-medium">
                  <input
                    id={`${modeId}-${m}`}
                    type="radio"
                    name={`${modeId}-mode`}
                    className="size-4 accent-primary"
                    checked={mode === m}
                    disabled={submit.isPending}
                    onChange={() => touch(setMode)(m)}
                  />
                  {MODES[m].title}
                </span>
                <span className="text-xs text-muted-foreground">{MODES[m].body}</span>
              </label>
            ))}
          </fieldset>

          {mode === "B" && (
            <MethodFields
              value={method}
              methods={METHOD_IDS}
              disabled={submit.isPending}
              onChange={touch(setMethod)}
            />
          )}

          <div className="flex flex-col gap-1.5">
            <Label htmlFor={messageId}>Message</Label>
            <Textarea
              id={messageId}
              value={message}
              disabled={submit.isPending}
              aria-invalid={(capacity !== null && !fits) || undefined}
              placeholder="The secret to hide and then try to read back"
              autoComplete="off"
              spellCheck={false}
              onChange={(e) => touch(setMessage)(e.target.value)}
              className="max-h-64 font-mono"
            />
            {capacity === null ? (
              <p className="text-xs text-muted-foreground">
                Capacity appears once an image is chosen.
              </p>
            ) : (
              <>
                <CapacityMeter used={used} capacity={capacity.capacity} />
                {mode === "A" && (
                  <p className="text-xs text-muted-foreground">
                    Every method must fit the message; {METHOD_INFO[capacity.method].label} holds
                    least in this image.
                  </p>
                )}
              </>
            )}
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>3. Attacks</CardTitle>
          <CardDescription>
            {mode === "A"
              ? "“Compare methods” always uses the standard set. Switch to “Tune one method” to build your own."
              : "What happens to the stego image before the message is read back."}
          </CardDescription>
        </CardHeader>
        <CardContent>
          {mode === "A" ? (
            <StandardSet />
          ) : (
            <ScenarioBuilder
              value={draft}
              built={built}
              onChange={touch(setDraft)}
              disabled={submit.isPending}
            />
          )}
        </CardContent>
      </Card>

      {tooMany && (
        <Alert variant="destructive" role="alert">
          That would run {variants} attacks; an experiment runs at most {MAX_EXPERIMENT_VARIANTS}.
        </Alert>
      )}
      {otherError && <Alert role="status">{otherError}</Alert>}
      {submit.isError && (
        <Alert variant="destructive" role="alert">
          {requestErrorMessage(submit.error)}
        </Alert>
      )}

      {mode === "B" && (
        <p className="text-sm text-muted-foreground">
          Will run: <span className="font-medium text-foreground">{formatSelection(method)}</span>
          {" · "}
          {variants} attack{variants === 1 ? "" : "s"}
        </p>
      )}

      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" disabled={!canSubmit}>
          {submit.isPending ? <Loader2 className="animate-spin" /> : <FlaskConical />}
          {cooldown.secondsLeft > 0
            ? `Try again in ${formatCountdown(cooldown.secondsLeft)}`
            : submit.isPending
              ? "Submitting…"
              : "Run experiment"}
        </Button>
        <span className="text-sm text-muted-foreground">
          {!image
            ? "Choose an image first."
            : message.length === 0
              ? "Enter a message."
              : `${variants} run${variants === 1 ? "" : "s"}${
                  mode === "A"
                    ? ` (${METHOD_IDS.length} methods × ${variants / METHOD_IDS.length} attacks)`
                    : ""
                }`}
        </span>
      </div>
    </form>
  );
}

function StandardSet() {
  const items = [
    "No attack",
    "JPEG q90, q75, q50",
    "Resize ×0.75, ×0.5",
    "Blur σ0.5, σ1, σ2",
    "Resize ×0.5 → JPEG q75",
    "Blur σ1 → JPEG q75",
  ];
  return (
    <ul className="flex flex-wrap gap-1.5">
      {items.map((i) => (
        <li key={i} className="rounded-full bg-secondary px-2.5 py-1 text-xs">
          {i}
        </li>
      ))}
    </ul>
  );
}
