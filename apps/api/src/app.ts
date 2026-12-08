import type {
  ImageRepository,
  OperationRepository,
  RefreshTokenRepository,
  UserKeyRepository,
  UserRepository,
} from "@stego/db";
import {
  createMessageHandoff,
  createProgressStore,
  type HandoffCipher,
  type KeyValueStore,
  type WakePublisher,
} from "@stego/kv";
import type { ObjectStore } from "@stego/storage";
import { type ConcurrencyLimit, createConcurrencyLimit } from "./lib/concurrency-limit.ts";
import { requireOrigin } from "./lib/csrf.ts";
import type { DegradationLog } from "./lib/degradation.ts";
import { API_PREFIX, errorResponse, HttpError, mount } from "./lib/http.ts";
import { authRoutes, createRequireUser } from "./modules/auth/routes.ts";
import { createAuthService } from "./modules/auth/service.ts";
import { createAccessTokens } from "./modules/auth/tokens.ts";
import { experimentRoutes } from "./modules/experiments/routes.ts";
import { healthRoutes } from "./modules/health/routes.ts";
import { imageRoutes, MAX_REQUEST_BYTES } from "./modules/images/routes.ts";
import { createImageService, type ImageLimits } from "./modules/images/service.ts";
import type { KeyEnvelope } from "./modules/keys/envelope.ts";
import { keyRoutes } from "./modules/keys/routes.ts";
import { createKeyService } from "./modules/keys/service.ts";
import { operationRoutes } from "./modules/operations/routes.ts";
import { createOperationService } from "./modules/operations/service.ts";

const ACCESS_TTL_SECONDS = 15 * 60;
const REFRESH_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const IMAGE_URL_TTL_SECONDS = 10 * 60;
const DECODE_SLOTS = 2;

export interface ServerDeps {
  port: number;
  /** Readiness probe for Postgres. */
  db: { ping(): Promise<boolean> };
  kv: KeyValueStore;
  /** Wakes the worker after a job was enqueued. */
  wake: WakePublisher;
  storage: Pick<ObjectStore, "ping" | "put" | "delete" | "presignGet">;
  users: UserRepository;
  images: ImageRepository;
  operations: OperationRepository;
  refreshTokens: RefreshTokenRepository;
  userKeys: UserKeyRepository;
  jwtSecret: string;
  /** Seals the stego key and messages handed to the worker through Redis. */
  handoffCipher: HandoffCipher;
  /** Seals users' keys in Postgres (ADR 12). */
  keyEnvelope: KeyEnvelope;
  /** The web app's origin: the only one allowed to make state-changing requests. */
  appOrigin: string;
  /** Peers allowed to set X-Client-IP (see lib/client-ip.ts). */
  trustedProxies: ReadonlySet<string>;
  /** Concurrent image decodes allowed in this process (default 2). Uploads beyond it get a 503. */
  decodeLimit?: ConcurrencyLimit;
  /** Per-user image caps (default: the contract constants). */
  imageLimits?: ImageLimits;
  /** Where the auth module reports failing open without Redis (default: the process-wide log). */
  degraded?: DegradationLog;
}

export function createServer({
  port,
  db,
  kv,
  wake,
  storage,
  users,
  images,
  operations,
  refreshTokens,
  userKeys,
  jwtSecret,
  handoffCipher,
  keyEnvelope,
  appOrigin,
  trustedProxies,
  decodeLimit = createConcurrencyLimit(DECODE_SLOTS),
  imageLimits,
  degraded,
}: ServerDeps) {
  const auth = createAuthService({
    users,
    refreshTokens,
    kv,
    accessTokens: createAccessTokens({ secret: jwtSecret, ttlSeconds: ACCESS_TTL_SECONDS }),
    refreshTtlMs: REFRESH_TTL_MS,
    accessTtlMs: ACCESS_TTL_SECONDS * 1000,
    degraded,
  });

  const requireUser = createRequireUser(auth);
  const keyService = createKeyService({ keys: userKeys, envelope: keyEnvelope });
  const imageService = createImageService({
    images,
    storage,
    urlTtlSeconds: IMAGE_URL_TTL_SECONDS,
    decodeLimit,
    limits: imageLimits,
  });

  const operationService = createOperationService({
    operations,
    images,
    imageUrls: imageService,
    handoff: createMessageHandoff(kv, handoffCipher),
    keys: keyService,
    wake,
    kv,
    progress: createProgressStore(kv),
  });

  return Bun.serve({
    port,
    // Bun applies one body limit to the whole server, so it is sized for uploads. JSON bodies are held to
    // 64 KiB by `parseBody`, uploads to MAX_UPLOAD_BYTES by the upload route.
    maxRequestBodySize: MAX_REQUEST_BYTES,
    routes: requireOrigin(
      {
        ...mount(API_PREFIX, healthRoutes({ db, kv, storage })),
        ...mount(
          API_PREFIX,
          authRoutes({
            auth,
            kv,
            accessTtlSeconds: ACCESS_TTL_SECONDS,
            refreshTtlMs: REFRESH_TTL_MS,
            secureCookies: appOrigin.startsWith("https:"),
            trustedProxies,
            degraded,
          }),
        ),
        ...mount(API_PREFIX, keyRoutes({ keys: keyService, kv, requireUser })),
        ...mount(API_PREFIX, imageRoutes({ images: imageService, kv, requireUser })),
        ...mount(API_PREFIX, operationRoutes({ operations: operationService, kv, requireUser })),
        ...mount(API_PREFIX, experimentRoutes({ operations: operationService, kv, requireUser })),
      },
      appOrigin,
    ),
    fetch() {
      return errorResponse(new HttpError(404, "not_found", "Route not found"));
    },
    error: errorResponse,
  });
}
