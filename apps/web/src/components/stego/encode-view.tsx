"use client";

import {
  type EncodeRequest,
  ImageDetail,
  ImageRecipe,
  MAX_LAYERS,
  type MethodSelection,
  type Operation,
  OperationAccepted,
  type StegoMethod,
} from "@stego/contracts";
import { useMutation, useQuery } from "@tanstack/react-query";
import {
  Check,
  Copy,
  Download,
  KeyRound,
  Layers,
  Loader2,
  Plus,
  RotateCcw,
  ScanSearch,
  Trash2,
} from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useId, useState } from "react";
import { type AccountKeyState, HideKeyCard } from "@/components/keys/key-card.tsx";
import { CapacityMeter } from "@/components/stego/capacity-meter.tsx";
import { ImageCompare } from "@/components/stego/image-compare.tsx";
import { ImagePicker } from "@/components/stego/image-picker.tsx";
import { MethodFields } from "@/components/stego/method-fields.tsx";
import { OperationStatus } from "@/components/stego/operation-status.tsx";
import { Alert } from "@/components/ui/alert.tsx";
import { Button } from "@/components/ui/button.tsx";
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card.tsx";
import { Label } from "@/components/ui/label.tsx";
import { Skeleton } from "@/components/ui/skeleton.tsx";
import { Textarea } from "@/components/ui/textarea.tsx";
import { useApiQuery } from "@/hooks/use-api-query.ts";
import { formatCountdown, useCooldown } from "@/hooks/use-cooldown.ts";
import { isFinished, useOperation } from "@/hooks/use-operation.ts";
import { usePickedImage } from "@/hooks/use-picked-image.ts";
import { ApiRequestError, apiGet, apiPost } from "@/lib/api.ts";
import { capacityBytes, messageBytes } from "@/lib/capacity.ts";
import { fetchKeyVersions, KEY_VERSIONS_QUERY_KEY } from "@/lib/key-api.ts";
import { defaultSelection, METHOD_IDS, METHOD_INFO, selectionError } from "@/lib/methods.ts";
import { capacityRefusal, requestErrorMessage } from "@/lib/operation-errors.ts";
import { ownRecipeErrorMessage, recipeFileContent, recipeFilename } from "@/lib/recipe.ts";

interface LayerDraft {
  key: number;
  method: MethodSelection;
  message: string;
}

let nextKey = 0;
const newLayer = (id: StegoMethod): LayerDraft => ({
  key: nextKey++,
  method: defaultSelection(id),
  message: "",
});

export function EncodeView() {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const operationId = searchParams.get("operation");
  const imageId = searchParams.get("image");

  function showOperation(id: string | null) {
    router.replace(id ? `${pathname}?operation=${id}` : pathname, { scroll: false });
  }

  return operationId ? (
    <EncodeResultView operationId={operationId} onReset={() => showOperation(null)} />
  ) : (
    <EncodeForm key={imageId ?? ""} initialImageId={imageId} onAccepted={showOperation} />
  );
}

function EncodeForm({
  initialImageId,
  onAccepted,
}: {
  initialImageId: string | null;
  onAccepted: (id: string) => void;
}) {
  const { image, setImage, loading, notFound } = usePickedImage(initialImageId);
  const [layers, setLayers] = useState<LayerDraft[]>(() => [newLayer("lsb")]);
  const cooldown = useCooldown();
  const versions = useQuery({ queryKey: KEY_VERSIONS_QUERY_KEY, queryFn: fetchKeyVersions });
  const active = versions.data?.find((v) => v.status === "active");
  // A failed lookup leaves the choice to the API: the default request still uses the account key if there is one.
  const account: AccountKeyState = versions.isPending
    ? "loading"
    : versions.isError
      ? "sealed"
      : !active
        ? "none"
        : active.sealed
          ? "sealed"
          : "legacy";
  const [keyed, setKeyed] = useState(true);

  const submit = useMutation({
    mutationFn: (body: EncodeRequest) =>
      apiPost("/api/v1/operations/encode", body, OperationAccepted),
    onSuccess: (accepted) => onAccepted(accepted.id),
    onError: (error) => {
      if (error instanceof ApiRequestError && error.status === 429) {
        cooldown.start(error.retryAfterSeconds ?? 5);
      }
    },
  });

  const refusal = capacityRefusal(submit.error);
  const usedMethods = new Set(layers.map((l) => l.method.id));
  const freeMethods = METHOD_IDS.filter((m) => !usedMethods.has(m));

  const checks = layers.map((layer) => {
    const capacity = image ? capacityBytes(image.width, image.height, layer.method) : null;
    const used = messageBytes(layer.message);
    const paramsError = selectionError(layer.method);
    return {
      capacity,
      used,
      ok: !paramsError && layer.message.length > 0 && capacity !== null && used <= capacity,
    };
  });
  const canSubmit =
    image !== null &&
    checks.every((c) => c.ok) &&
    account !== "loading" &&
    !submit.isPending &&
    cooldown.secondsLeft === 0;

  function update(key: number, patch: Partial<LayerDraft>) {
    submit.reset();
    setLayers((ls) => ls.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  }

  function onSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (!canSubmit || !image) return;
    submit.mutate({
      imageId: image.id,
      layers: layers.map((l) => ({ method: l.method, message: l.message })),
      // Unticked, or no account key to use: say so, so the API never falls back to a key on its own.
      keyed: account === "sealed" && keyed,
    });
  }

  return (
    <form onSubmit={onSubmit} className="flex flex-col gap-6">
      <Card>
        <CardHeader>
          <CardTitle>1. Cover image</CardTitle>
          <CardDescription>The image the message is hidden in.</CardDescription>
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
          <CardTitle>2. Method and message</CardTitle>
          <CardDescription>
            Up to {MAX_LAYERS} layers, one per method, each with its own message.
          </CardDescription>
          <CardAction>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={freeMethods.length === 0 || submit.isPending}
              onClick={() => {
                const free = freeMethods[0];
                if (free) setLayers((ls) => [...ls, newLayer(free)]);
              }}
            >
              <Plus />
              Add layer
            </Button>
          </CardAction>
        </CardHeader>
        <CardContent className="flex flex-col gap-6">
          {layers.map((layer, index) => (
            <LayerEditor
              key={layer.key}
              index={index}
              layered={layers.length > 1}
              layer={layer}
              methods={[layer.method.id, ...freeMethods]}
              capacity={checks[index]?.capacity ?? null}
              used={checks[index]?.used ?? 0}
              refused={refusal?.layer === index || (layers.length === 1 && refusal !== null)}
              disabled={submit.isPending}
              onChange={(patch) => update(layer.key, patch)}
              onRemove={() => {
                submit.reset();
                setLayers((ls) => ls.filter((l) => l.key !== layer.key));
              }}
            />
          ))}
          {layers.length > 1 && (
            <p className="flex items-start gap-2 text-xs text-muted-foreground">
              <Layers className="mt-0.5 size-3.5 shrink-0" />
              Layers are embedded in a fixed order and disturb each other, so a set of messages that
              each fit can still be refused once all of them are in the image.
            </p>
          )}
        </CardContent>
      </Card>

      <HideKeyCard
        step={3}
        account={account}
        enabled={keyed}
        onEnabledChange={(on) => {
          submit.reset();
          setKeyed(on);
        }}
        disabled={submit.isPending}
      />

      {submit.isError && (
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
              : "Hide message"}
        </Button>
        {!image && <span className="text-sm text-muted-foreground">Choose an image first.</span>}
      </div>
    </form>
  );
}

function LayerEditor({
  index,
  layered,
  layer,
  methods,
  capacity,
  used,
  refused,
  disabled,
  onChange,
  onRemove,
}: {
  index: number;
  layered: boolean;
  layer: LayerDraft;
  methods: StegoMethod[];
  capacity: number | null;
  used: number;
  refused: boolean;
  disabled: boolean;
  onChange: (patch: Partial<LayerDraft>) => void;
  onRemove: () => void;
}) {
  const id = useId();
  const over = capacity !== null && used > capacity;

  return (
    <fieldset className="flex flex-col gap-4 rounded-lg border p-4">
      <legend className="flex items-center gap-2 px-1 text-sm font-medium">
        {layered ? `Layer ${index + 1}` : "Method"}
        {layered && (
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            onClick={onRemove}
            disabled={disabled}
            aria-label={`Remove layer ${index + 1}`}
          >
            <Trash2 />
          </Button>
        )}
      </legend>
      <MethodFields
        value={layer.method}
        methods={methods}
        disabled={disabled}
        onChange={(method) => onChange({ method })}
      />
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={`${id}-message`}>Message</Label>
        <Textarea
          id={`${id}-message`}
          value={layer.message}
          disabled={disabled}
          aria-invalid={over || refused || undefined}
          placeholder="The secret to hide"
          autoComplete="off"
          spellCheck={false}
          onChange={(e) => onChange({ message: e.target.value })}
          className="max-h-64 font-mono"
        />
        {capacity === null ? (
          <p className="text-xs text-muted-foreground">Capacity appears once an image is chosen.</p>
        ) : (
          <CapacityMeter used={used} capacity={capacity} />
        )}
      </div>
    </fieldset>
  );
}

function EncodeResultView({ operationId, onReset }: { operationId: string; onReset: () => void }) {
  const { data: operation, error } = useOperation(operationId);

  return (
    <div className="flex flex-col gap-6">
      <Card>
        <CardHeader>
          <CardTitle>Encoding</CardTitle>
          <CardDescription>The job runs in the background; this page follows it.</CardDescription>
          <CardAction>
            <Button variant="outline" size="sm" onClick={onReset}>
              <RotateCcw />
              New encode
            </Button>
          </CardAction>
        </CardHeader>
        <CardContent>
          <OperationStatus operation={operation} error={error} />
        </CardContent>
      </Card>
      {operation?.type === "encode" &&
        isFinished(operation) &&
        operation.status === "succeeded" && <EncodeOutcome operation={operation} />}
      {operation && operation.type !== "encode" && (
        <Alert variant="destructive">This operation is not an encode.</Alert>
      )}
    </div>
  );
}

function EncodeOutcome({ operation }: { operation: Operation }) {
  const result = operation.result?.kind === "encode" ? operation.result : null;
  const stego = operation.resultImage;
  const source = useApiQuery(`/api/v1/images/${operation.sourceImageId}`, ImageDetail, {
    enabled: operation.sourceImageId !== null,
    staleTime: 60_000,
  });

  return (
    <>
      {result?.receipt && operation.resultImage && (
        <RecipeCard
          key={operation.id}
          operationId={operation.id}
          imageId={operation.resultImage.id}
        />
      )}
      {result && (
        <Card>
          <CardHeader>
            <CardTitle>Result</CardTitle>
            <CardDescription>Quality of the stego image against the cover.</CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-4">
            <dl className="grid grid-cols-3 gap-4 text-sm">
              <Metric
                label="PSNR"
                value={result.psnr === null ? "∞ (identical)" : `${result.psnr.toFixed(2)} dB`}
              />
              <Metric label="SSIM" value={result.ssim === null ? "n/a" : result.ssim.toFixed(4)} />
              <Metric label="Encode time" value={`${result.encodeMs.toFixed(0)} ms`} />
            </dl>
            <table className="w-full text-sm">
              <thead className="text-left text-xs text-muted-foreground">
                <tr>
                  <th className="py-1 font-medium">Layer</th>
                  <th className="py-1 font-medium">Method</th>
                  <th className="py-1 text-right font-medium">Message</th>
                  <th className="py-1 text-right font-medium">Capacity</th>
                </tr>
              </thead>
              <tbody className="tabular-nums">
                {result.layers.map((layer, i) => (
                  <tr key={layer.method} className="border-t">
                    <td className="py-1.5">{i + 1}</td>
                    <td className="py-1.5">{METHOD_INFO[layer.method].label}</td>
                    <td className="py-1.5 text-right">{layer.messageBytes} B</td>
                    <td className="py-1.5 text-right">{layer.capacityBytes} B</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader>
          <CardTitle>Stego image</CardTitle>
          <CardDescription>
            Downloaded exactly as stored. Any re-encoding (screenshots, messengers, JPEG) can
            destroy the message.
          </CardDescription>
          {stego && (
            <CardAction>
              <Button variant="outline" size="sm" asChild>
                <Link href={`/decode?image=${stego.id}`}>
                  <ScanSearch />
                  Decode this image
                </Link>
              </Button>
            </CardAction>
          )}
        </CardHeader>
        <CardContent>
          {!stego ? (
            <p className="text-sm text-muted-foreground">The stego image is no longer stored.</p>
          ) : source.data ? (
            <ImageCompare
              before={source.data}
              after={stego}
              fileName={`stego-${stego.id.slice(0, 8)}.png`}
            />
          ) : source.isError || operation.sourceImageId === null ? (
            <ImageCompareUnavailable stego={stego} />
          ) : (
            <Skeleton className="aspect-video w-full" />
          )}
        </CardContent>
      </Card>
    </>
  );
}

/** The cover was deleted: offer the download alone. */
function ImageCompareUnavailable({ stego }: { stego: ImageDetail }) {
  return (
    <div className="flex flex-col gap-2">
      <p className="text-sm text-muted-foreground">
        The cover image was deleted, so there is nothing to compare against.
      </p>
      <Button asChild className="self-start">
        <a href={stego.url} target="_blank" rel="noopener noreferrer">
          Open PNG
        </a>
      </Button>
    </div>
  );
}

function Metric({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex flex-col gap-0.5">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="font-medium tabular-nums">{value}</dd>
    </div>
  );
}

/**
 * The recipe of an image hidden with the account key (ADR 13). It is a secret for this one image, so it is
 * fetched only when asked for and kept in this component's state, never in the query cache.
 */
function RecipeCard({ operationId, imageId }: { operationId: string; imageId: string }) {
  const [recipe, setRecipe] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  async function reveal() {
    setLoading(true);
    setError(null);
    try {
      setRecipe((await apiGet(`/api/v1/images/${imageId}/recipe`, ImageRecipe)).recipe);
    } catch (failure) {
      setError(ownRecipeErrorMessage(failure));
    } finally {
      setLoading(false);
    }
  }

  function download() {
    if (!recipe) return;
    const url = URL.createObjectURL(new Blob([recipeFileContent(recipe)], { type: "text/plain" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = recipeFilename(operationId);
    link.click();
    URL.revokeObjectURL(url);
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Recipe</CardTitle>
        <CardDescription>
          To let someone read this image, give them the image and its recipe. The recipe opens this
          image and no other, and your key stays with you. Revoking your key cuts it off.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {recipe ? (
          <>
            <code className="rounded-lg border bg-muted/40 p-3 font-mono text-sm break-all">
              {recipe}
            </code>
            <div className="flex gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={async () => {
                  await navigator.clipboard.writeText(recipe).catch(() => undefined);
                  setCopied(true);
                  setTimeout(() => setCopied(false), 1500);
                }}
              >
                {copied ? <Check /> : <Copy />}
                {copied ? "Copied" : "Copy"}
              </Button>
              <Button type="button" variant="outline" size="sm" onClick={download}>
                <Download />
                Download
              </Button>
            </div>
          </>
        ) : (
          <div>
            <Button type="button" variant="outline" size="sm" onClick={reveal} disabled={loading}>
              {loading ? <Loader2 className="animate-spin" /> : <KeyRound />}
              Show recipe
            </Button>
          </div>
        )}
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
      </CardContent>
    </Card>
  );
}
