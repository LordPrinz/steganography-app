import { timingSafeEqual } from "node:crypto";
import {
  AUTO_SELECTIONS,
  DEFAULT_SCENARIOS,
  type DecodeParams,
  type DecodeRequest,
  decodeReceipt,
  decodeRecipe,
  decodeSalt,
  type EncodeParams,
  type EncodeRequest,
  EXPERIMENT_MAX_PIXELS,
  EXPERIMENT_MIN_SIDE,
  type Experiment,
  type ExperimentParams,
  type ExperimentRequest,
  encodeRecipe,
  encodeSalt,
  type ImageDetail,
  type KeyErrorCode,
  type ListOperationsQuery,
  MAX_ACTIVE_OPERATIONS_PER_USER,
  MAX_EXPERIMENT_VARIANTS,
  type MethodSelection,
  type Operation,
  type OperationAccepted,
  type OperationListItem,
  type OperationPage,
  OperationResult,
  OperationResultSummary,
  OperationSummary,
  OperationType,
  PLACEMENT_SALT_BYTES,
  type Placement,
  type Recipe,
  StegoMethod,
} from "@stego/contracts";
import type {
  ImageRepository,
  KeysetCursor,
  NewOperation,
  OperationRepository,
  OperationView,
} from "@stego/db";
import { capacityLayered, createMethod, deriveImageKey, MAX_MESSAGE_BYTES } from "@stego/engine";
import type { KeyValueStore, MessageHandoff, ProgressStore, WakePublisher } from "@stego/kv";
import { z } from "zod";
import { encodeCursor } from "../../lib/cursor.ts";
import type { ImageService } from "../images/service.ts";
import { decodeKey } from "../keys/generate.ts";
import type { KeyService } from "../keys/service.ts";

/** The source image does not exist or belongs to someone else. */
export class SourceNotFoundError extends Error {
  override readonly name = "SourceNotFoundError";
}

/** The method rejects its parameters (a combination the contract schema cannot express). */
export class InvalidMethodError extends Error {
  override readonly name = "InvalidMethodError";
}

/** The message does not fit the image. The sizes are UTF-8 bytes; neither one is the message. */
export class MessageTooLargeError extends Error {
  override readonly name = "MessageTooLargeError";

  constructor(
    readonly needed: number,
    readonly available: number,
    /** The method that does not hold it, when a request involves several (an experiment). */
    readonly method?: MethodSelection["id"],
    /** Index of the layer in the request, for an encode or a layered experiment. */
    readonly layer?: number,
  ) {
    super("Message does not fit in the image");
  }
}

/**
 * The presented key or placement is refused: on encode, a typed key that is not the caller's active key; on
 * decode, a key nobody was issued, a revoked one, or a placement the caller cannot open. The code is the API's.
 */
export class KeyRejectedError extends Error {
  override readonly name = "KeyRejectedError";

  constructor(readonly code: KeyErrorCode) {
    super("The key was not accepted");
  }
}

/** The image was not hidden with an account key, so there is no recipe to give (ADR 13). */
export class NoRecipeError extends Error {
  override readonly name = "NoRecipeError";
}

/** Encode found no account key while the service requires one (ADR 12, off by default). */
export class AccountKeyRequiredError extends Error {
  override readonly name = "AccountKeyRequiredError";
}

/** The image is larger than an experiment accepts. */
export class ExperimentImageTooLargeError extends Error {
  override readonly name = "ExperimentImageTooLargeError";

  constructor(
    readonly pixels: number,
    readonly maxPixels: number,
  ) {
    super("Image is too large for an experiment");
  }
}

/** The request would run more method and scenario combinations than an experiment may. */
export class TooManyVariantsError extends Error {
  override readonly name = "TooManyVariantsError";

  constructor(
    readonly variants: number,
    readonly maxVariants: number,
  ) {
    super("Experiment has too many variants");
  }
}

/** The image has a side shorter than an experiment's measures can handle. */
export class ExperimentImageTooSmallError extends Error {
  override readonly name = "ExperimentImageTooSmallError";

  constructor(readonly minSide: number) {
    super("Image is too small for an experiment");
  }
}

/** The user already has as many queued or running operations as allowed. */
export class TooManyActiveOperationsError extends Error {
  override readonly name = "TooManyActiveOperationsError";
}

/** The operation is still queued or running; only a finished one can be deleted. */
export class OperationActiveError extends Error {
  override readonly name = "OperationActiveError";
}

export interface OperationService {
  /**
   * Throws `KeyRejectedError` (a `key` that is not the user's active key), `SourceNotFoundError`,
   * `InvalidMethodError`, `MessageTooLargeError` or `TooManyActiveOperationsError`.
   */
  encode(userId: string, request: EncodeRequest): Promise<OperationAccepted>;
  /** Throws `KeyRejectedError`, `SourceNotFoundError`, `InvalidMethodError` or `TooManyActiveOperationsError`. */
  decode(userId: string, request: DecodeRequest): Promise<OperationAccepted>;
  /**
   * The recipe of the user's image hidden with the account key (ADR 13): it opens that image and no other.
   * Derived on each call and never stored. Throws `SourceNotFoundError`, `NoRecipeError` or `KeyRejectedError`
   * (`key_revoked` after a revoke).
   */
  recipe(userId: string, imageId: string): Promise<Recipe>;
  /**
   * Queues a robustness experiment. Throws `SourceNotFoundError`, `ExperimentImageTooLargeError`,
   * `TooManyVariantsError`, `InvalidMethodError`, `MessageTooLargeError` (the message must fit every
   * method it runs) or `TooManyActiveOperationsError`.
   */
  experiment(userId: string, request: ExperimentRequest): Promise<OperationAccepted>;
  /** Null when the operation does not exist, is not an experiment or belongs to someone else. */
  getExperiment(userId: string, id: string): Promise<Experiment | null>;
  /** Null when the operation does not exist or belongs to someone else. */
  get(userId: string, id: string): Promise<Operation | null>;
  /** Newest first, with no URLs and no revealed message. */
  list(
    userId: string,
    options: Pick<ListOperationsQuery, "limit" | "type" | "status" | "method"> & {
      after?: KeysetCursor;
    },
  ): Promise<OperationPage>;
  /** Removes the entry, not its images. False when it does not exist or belongs to someone else; throws `OperationActiveError` while it is queued or running. */
  remove(userId: string, id: string): Promise<boolean>;
}

export interface OperationServiceDeps {
  operations: OperationRepository;
  images: Pick<ImageRepository, "findOwned" | "findPlacementBySha">;
  /** Presigns the result image after checking the user owns it. */
  imageUrls: Pick<ImageService, "get">;
  handoff: Pick<
    MessageHandoff,
    "putMessages" | "putKey" | "deleteMessage" | "getRevealed" | "deleteRevealed"
  >;
  /**
   * Checks a typed key (ADR 10, the caller's own), opens the account key (ADR 12) and the version a recipe
   * names (ADR 13).
   */
  keys: Pick<KeyService, "verifyUserKey" | "resolveAccountKey" | "openVersion" | "markUsed">;
  /**
   * Refuse an encode without a key when the user has no account key, instead of hiding unkeyed
   * (`AccountKeyRequiredError`). Off by default (ADR 12).
   */
  requireAccountKey?: boolean;
  /** Told after each new job committed, so an idle worker picks it up without waiting for its poll. */
  wake: WakePublisher;
  /** Caches finished operations for polling. */
  kv: Pick<KeyValueStore, "get" | "set" | "del">;
  /** Live progress of running experiments. */
  progress: Pick<ProgressStore, "get">;
  maxActive?: number;
  maxVariants?: number;
  cacheTtlMs?: number;
  /** Milliseconds since the epoch; tests set it. */
  now?: () => number;
  log?: Pick<Console, "error">;
}

const DEFAULT_CACHE_TTL_MS = 10 * 60_000;

/** What a finished operation shows apart from the parts that must stay fresh: URL and revealed message. */
const CachedOperation = OperationSummary.extend({ userId: z.string() });
type CachedOperation = z.infer<typeof CachedOperation>;

/** What a decode revealed, by method; anything else in the entry is dropped. */
const Revealed = z.partialRecord(StegoMethod, z.string());

const cacheKey = (id: string) => `op:${id}:view`;

function toSummary(row: OperationView): OperationSummary {
  return { ...baseSummary(row), result: OperationResult.safeParse(row.result).data ?? null };
}

/** The history list's row: an experiment's variants and aggregates stay on its own endpoint. */
function toListItem(row: OperationView): OperationListItem {
  return { ...baseSummary(row), result: OperationResultSummary.safeParse(row.result).data ?? null };
}

function baseSummary(row: OperationView): Omit<OperationSummary, "result"> {
  return {
    id: row.id,
    type: OperationType.parse(row.type),
    status: row.status,
    method: row.method ?? "auto",
    sourceImageId: row.source_image_id,
    resultImageId: row.result_image_id,
    params: row.params,
    // Only a failed job's code is a result; a retrying job still carries its last attempt's code.
    error: row.status === "failed" ? row.error : null,
    failedLayer: row.status === "failed" ? row.failure_layer : null,
    createdAt: row.created_at.toISOString(),
  };
}

/** Succeeded and failed operations never change again. */
const isFinished = ({ status }: CachedOperation) => status === "succeeded" || status === "failed";

/** Returns the selection's method, or throws `InvalidMethodError`. */
function buildMethod(selection: MethodSelection) {
  try {
    return createMethod(selection);
  } catch (error) {
    if (error instanceof RangeError) throw new InvalidMethodError(error.message);
    throw error;
  }
}

export function createOperationService({
  operations,
  images,
  imageUrls,
  handoff,
  keys,
  requireAccountKey = false,
  wake,
  kv,
  progress,
  maxActive = MAX_ACTIVE_OPERATIONS_PER_USER,
  maxVariants = MAX_EXPERIMENT_VARIANTS,
  cacheTtlMs = DEFAULT_CACHE_TTL_MS,
  now = Date.now,
  log = console,
}: OperationServiceDeps): OperationService {
  /**
   * A variant (an attacked image of the lab) can be decoded, but not encoded into or attacked again,
   * and none can be used once it expired.
   */
  async function ownedImage(userId: string, id: string, { allowVariant = false } = {}) {
    const image = await images.findOwned(userId, id);
    if (!image || (image.kind === "variant" && !allowVariant)) throw new SourceNotFoundError();
    if (image.expires_at && image.expires_at.getTime() <= now()) throw new SourceNotFoundError();
    return image;
  }

  /**
   * Each message must fit its own method's capacity (layers do not share bit positions, ADR 9). Throws
   * `MessageTooLargeError` for the first that does not; `indexed` adds its index in the request.
   */
  function checkLayerCapacity(
    image: { width: number; height: number },
    layers: readonly { method: MethodSelection; message: string }[],
    indexed: boolean,
  ) {
    const built = layers.map(({ method }) => buildMethod(method));
    const available = capacityLayered(image.width, image.height, built);
    layers.forEach(({ method, message }, index) => {
      const needed = new TextEncoder().encode(message).byteLength;
      const limit = Math.min(available[index] as number, MAX_MESSAGE_BYTES);
      if (needed > limit) {
        throw new MessageTooLargeError(needed, limit, method.id, indexed ? index : undefined);
      }
    });
  }

  /** The key bytes to hand over, or null for an unkeyed request; throws `KeyRejectedError`. */
  async function checkedKey(userId: string, rawKey: string | undefined) {
    if (rawKey === undefined) return null;
    const verified = await keys.verifyUserKey(userId, rawKey);
    if (!verified.ok) throw new KeyRejectedError(verified.error);
    // verifyUserKey accepted it, so it decodes.
    return decodeKey(rawKey) as Uint8Array;
  }

  function placementSalt(placement: Placement): Uint8Array {
    const salt = decodeSalt(placement.salt);
    if (!salt) throw new KeyRejectedError("key_invalid");
    return salt;
  }

  /** The image key of version `placement.keyId` (any user's) for `placement`, from its envelope. */
  async function openImageKey(placement: Placement) {
    const salt = placementSalt(placement);
    const opened = await keys.openVersion(placement.keyId);
    if (!opened.ok) throw new KeyRejectedError(opened.error);
    try {
      return { userId: opened.userId, key: deriveImageKey(opened.key, salt) };
    } finally {
      opened.key.fill(0);
    }
  }

  /**
   * The placement and image key of a recipe someone gave the caller (ADR 13). The image key must be the one
   * the named version derives for the salt, so a made-up recipe is `key_invalid`; a version a revoke wiped
   * is `key_revoked`.
   */
  async function recipeKey(recipe: string) {
    const shared = decodeRecipe(recipe);
    if (!shared) throw new KeyRejectedError("key_invalid");
    let expected: Uint8Array | undefined;
    try {
      expected = (await openImageKey(shared.placement)).key;
      if (!timingSafeEqual(expected, shared.imageKey)) throw new KeyRejectedError("key_invalid");
      return shared;
    } catch (error) {
      shared.imageKey.fill(0);
      throw error;
    } finally {
      expected?.fill(0);
    }
  }

  /**
   * The image key for `placement`, from the user's own key version it names (ADR 12). Throws
   * `KeyRejectedError`: `key_invalid` when the version is not the user's, `key_revoked` after a revoke.
   */
  async function imageKey(userId: string, placement: Placement): Promise<Uint8Array> {
    const salt = placementSalt(placement);
    const resolved = await keys.resolveAccountKey(userId, placement.keyId);
    if (!resolved.ok) {
      throw new KeyRejectedError(resolved.error === "key_revoked" ? "key_revoked" : "key_invalid");
    }
    try {
      return deriveImageKey(resolved.key, salt);
    } finally {
      resolved.key.fill(0);
    }
  }

  /**
   * Where a decode's frame was placed (ADR 12), in this order: the image's own row, the newest image of
   * the user with the same bytes, the receipt. Null when none says, so the decode runs as before.
   */
  async function findPlacement(
    userId: string,
    image: { sha256: string; placement_salt: Uint8Array | null; placement_key_id: string | null },
    receipt: string | undefined,
  ): Promise<Placement | null> {
    if (image.placement_salt && image.placement_key_id) {
      return { keyId: image.placement_key_id, salt: encodeSalt(image.placement_salt) };
    }
    const copy = await images.findPlacementBySha(userId, image.sha256);
    if (copy) return { keyId: copy.keyId, salt: encodeSalt(copy.salt) };
    if (receipt === undefined) return null;
    // A receipt the contract accepts but this build cannot read names no key of the user.
    const placement = decodeReceipt(receipt);
    if (!placement) throw new KeyRejectedError("key_invalid");
    return placement;
  }

  // The message and the key go to Redis first, so a worker that claims the job right away finds it. If the
  // operation is not created after all, the message is dropped at once instead of waiting for its TTL.
  async function enqueue(
    operation: Omit<NewOperation, "id">,
    messages?: readonly string[],
    key: Uint8Array | null = null,
  ): Promise<OperationAccepted> {
    const id = crypto.randomUUID();
    const handsOver = messages !== undefined || key !== null;
    const discard = () =>
      handsOver
        ? handoff.deleteMessage(id).catch((error) => {
            log.error("Could not drop the handoff of an operation that was not created", error);
          })
        : Promise.resolve();
    try {
      if (messages !== undefined) await handoff.putMessages(id, messages);
      if (key !== null) await handoff.putKey(id, key);
    } catch (error) {
      await discard();
      throw error;
    }
    try {
      const row = await operations.createWithJob({ ...operation, id }, { maxActive });
      if (!row) {
        await discard();
        throw new TooManyActiveOperationsError();
      }
      // After the commit, never inside it: a worker woken early would find no job.
      await wake.notify();
      return { id, status: row.status };
    } catch (error) {
      if (!(error instanceof TooManyActiveOperationsError)) await discard();
      throw error;
    }
  }

  async function readCache(id: string): Promise<CachedOperation | null> {
    try {
      const raw = await kv.get(cacheKey(id));
      if (raw === null) return null;
      const parsed = CachedOperation.safeParse(JSON.parse(raw));
      return parsed.success ? parsed.data : null;
    } catch (error) {
      log.error("Operation cache unavailable; reading from the database", error);
      return null;
    }
  }

  async function writeCache(cached: CachedOperation): Promise<void> {
    try {
      await kv.set(cacheKey(cached.id), JSON.stringify(cached), cacheTtlMs);
    } catch (error) {
      log.error("Could not cache an operation", error);
    }
  }

  /** The operation's stored view, from the cache or the database; null unless it is the user's. */
  async function findSummary(userId: string, id: string): Promise<CachedOperation | null> {
    const cached = await readCache(id);
    // A cached entry of someone else's operation is as good as a miss: no second lookup.
    if (cached) return cached.userId === userId ? cached : null;
    const row = await operations.findOwned(userId, id);
    if (!row) return null;
    const summary = { ...toSummary(row), userId: row.user_id };
    if (isFinished(summary)) await writeCache(summary);
    return summary;
  }

  async function readProgress(id: string) {
    try {
      return await progress.get(id);
    } catch (error) {
      log.error("Could not read the progress of an experiment", error);
      return null;
    }
  }

  async function readRevealed(id: string) {
    try {
      const revealed = await handoff.getRevealed(id);
      return revealed && (Revealed.safeParse(revealed).data ?? null);
    } catch (error) {
      log.error("Could not read a revealed message", error);
      return null;
    }
  }

  return {
    async encode(userId, { imageId, layers, key, keyed }) {
      if (keyed === false && requireAccountKey) {
        throw new AccountKeyRequiredError("An account key is required to encode");
      }
      let keyBytes = await checkedKey(userId, key);
      const image = await ownedImage(userId, imageId);
      const selections = layers.map(({ method }) => method);
      checkLayerCapacity(image, layers, true);
      // No typed key: the account key places the frame with a key of this image's own (ADR 12). The salt is
      // drawn once here and stored in params, so a retried job hides at the same positions.
      // `keyed: false` asks for no key at all.
      let placement: Placement | undefined;
      if (keyBytes === null && keyed !== false) {
        const account = await keys.resolveAccountKey(userId);
        if (account.ok) {
          const salt = crypto.getRandomValues(new Uint8Array(PLACEMENT_SALT_BYTES));
          placement = { keyId: account.keyId, salt: encodeSalt(salt) };
          try {
            keyBytes = deriveImageKey(account.key, salt);
          } finally {
            account.key.fill(0);
          }
        } else if (requireAccountKey || keyed === true) {
          throw new AccountKeyRequiredError("An account key is required to encode");
        }
      }
      const params: EncodeParams = {
        layers: selections,
        ...(keyBytes && { keyed: true as const }),
        ...(placement && { placement }),
      };
      return enqueue(
        {
          userId,
          type: "encode",
          // One layer names its method; several have no single one and show as "auto" in the history.
          method: selections.length === 1 ? (selections[0]?.id ?? null) : null,
          sourceImageId: image.id,
          params,
        },
        layers.map(({ message }) => message),
        keyBytes,
      );
    },

    async decode(userId, { imageId, method, key, receipt, recipe }) {
      const typedKey = await checkedKey(userId, key);
      const image = await ownedImage(userId, imageId, { allowVariant: true });
      const selections = method === "auto" ? [] : Array.isArray(method) ? method : [method];
      for (const selection of selections) buildMethod(selection);
      // The caller's own placement (the image row, a copy, a receipt) wins: the image was hidden with their
      // account key (ADR 12). Otherwise a recipe opens the one image it was made for, whoever hid it (ADR 13).
      // A typed key is the legacy path (ADR 10), used only when neither says where the frame is.
      let placement = await findPlacement(userId, image, receipt);
      let keyBytes: Uint8Array | null = null;
      let sharedKeyId: string | null = null;
      if (placement) {
        typedKey?.fill(0);
        keyBytes = await imageKey(userId, placement);
      } else if (recipe !== undefined) {
        typedKey?.fill(0);
        const shared = await recipeKey(recipe);
        placement = shared.placement;
        keyBytes = shared.imageKey;
        sharedKeyId = placement.keyId;
      } else {
        keyBytes = typedKey;
      }
      const params: DecodeParams = {
        method,
        ...(keyBytes && { keyed: true as const }),
        ...(placement && { placement }),
      };
      const accepted = await enqueue(
        {
          userId,
          type: "decode",
          // Several methods (a layered decode) have no single one and show as "auto", like a layered encode.
          method: selections.length === 1 ? (selections[0]?.id ?? null) : null,
          sourceImageId: image.id,
          params,
        },
        undefined,
        keyBytes,
      );
      // Recorded only once queued: the key is someone else's, and a refused request must not show on their key page.
      if (sharedKeyId) {
        await keys.markUsed(sharedKeyId).catch((error) => {
          log.error("Could not record the use of a shared key version", error);
        });
      }
      return accepted;
    },

    async recipe(userId, imageId) {
      const image = await ownedImage(userId, imageId);
      if (!image.placement_salt || !image.placement_key_id) throw new NoRecipeError();
      const placement = { keyId: image.placement_key_id, salt: encodeSalt(image.placement_salt) };
      const opened = await openImageKey(placement);
      // The image row names a version of its owner; anything else is treated like an unknown version.
      if (opened.userId !== userId) {
        opened.key.fill(0);
        throw new KeyRejectedError("key_invalid");
      }
      try {
        return encodeRecipe({ placement, imageKey: opened.key });
      } finally {
        opened.key.fill(0);
      }
    },

    async experiment(userId, request) {
      const image = await ownedImage(userId, request.imageId);
      if (Math.min(image.width, image.height) < EXPERIMENT_MIN_SIDE) {
        throw new ExperimentImageTooSmallError(EXPERIMENT_MIN_SIDE);
      }
      const pixels = image.width * image.height;
      if (pixels > EXPERIMENT_MAX_PIXELS) {
        throw new ExperimentImageTooLargeError(pixels, EXPERIMENT_MAX_PIXELS);
      }
      const methods =
        request.mode === "A"
          ? AUTO_SELECTIONS
          : request.mode === "B"
            ? [request.method]
            : request.layers.map(({ method }) => method);
      const scenarios = request.mode === "A" ? DEFAULT_SCENARIOS : request.scenarios;
      const variants = methods.length * scenarios.length;
      if (variants > maxVariants) throw new TooManyVariantsError(variants, maxVariants);
      // Modes A and B hide one message with each method; layered hides one message per layer.
      const messages =
        request.mode === "layered"
          ? request.layers.map(({ message }) => message)
          : [request.message];
      checkLayerCapacity(
        image,
        methods.map((method, index) => ({
          method,
          message: messages[request.mode === "layered" ? index : 0] as string,
        })),
        request.mode === "layered",
      );
      // Expanded here, so the queued job does not change when the defaults do.
      const params: ExperimentParams = {
        mode: request.mode,
        methods: [...methods],
        scenarios: [...scenarios],
      };
      return enqueue(
        {
          userId,
          type: "experiment",
          method: methods.length === 1 && request.mode !== "A" ? (methods[0]?.id ?? null) : null,
          sourceImageId: image.id,
          params,
        },
        messages,
      );
    },

    async getExperiment(userId, id) {
      const cached = await findSummary(userId, id);
      if (cached?.type !== "experiment") return null;
      const running = cached.status === "queued" || cached.status === "running";
      const imageIds = new Set(
        cached.result?.kind === "experiment"
          ? cached.result.variants.flatMap(({ imageId }) => (imageId ? [imageId] : []))
          : [],
      );
      // Presigned per request, never cached; an image that expired meanwhile is left out.
      const details = await Promise.all(
        [...imageIds].map((imageId) => imageUrls.get(userId, imageId)),
      );
      const variantImages: Record<string, ImageDetail> = {};
      for (const detail of details) if (detail) variantImages[detail.id] = detail;
      const { userId: _, resultImageId: __, ...summary } = cached;
      return { ...summary, progress: running ? await readProgress(id) : null, variantImages };
    },

    async get(userId, id) {
      const cached = await findSummary(userId, id);
      if (!cached) return null;
      const resultImage = cached.resultImageId
        ? await imageUrls.get(userId, cached.resultImageId)
        : null;
      const revealed =
        cached.type === "decode" && cached.status === "succeeded" ? await readRevealed(id) : null;
      const { userId: _, resultImageId: __, ...summary } = cached;
      return { ...summary, resultImage, revealed };
    },

    async list(userId, { limit, after, type, status, method }) {
      const page = await operations.listPage(userId, {
        limit,
        after,
        filter: { type, status, method: method === "auto" ? null : method },
      });
      return {
        operations: page.operations.map(toListItem),
        nextCursor: page.next && encodeCursor(page.next),
      };
    },

    async remove(userId, id) {
      const row = await operations.findOwned(userId, id);
      if (!row) return false;
      if (!(await operations.deleteFinishedOwned(userId, id))) throw new OperationActiveError();
      // The cached view and a revealed message would keep answering for the owner after the row is gone.
      await Promise.all([
        kv.del(cacheKey(id)).catch((error) => {
          log.error("Could not drop a deleted operation from the cache", error);
        }),
        handoff.deleteRevealed(id).catch((error) => {
          log.error("Could not drop the revealed message of a deleted operation", error);
        }),
      ]);
      return true;
    },
  };
}
