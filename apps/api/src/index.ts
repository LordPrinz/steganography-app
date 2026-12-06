import {
  createDb,
  createImageRepository,
  createOperationRepository,
  createRefreshTokenRepository,
  createUserKeyRepository,
  createUserRepository,
  pingDb,
} from "@stego/db";
import {
  createHandoffCipher,
  createRedisStore,
  createRedisWakePublisher,
  keepConnected,
} from "@stego/kv";
import { createS3ObjectStore } from "@stego/storage";
import { RedisClient } from "bun";
import { createServer } from "./app.ts";
import { loadEnv } from "./env.ts";
import { createKeyEnvelope } from "./modules/keys/envelope.ts";

const env = loadEnv();
const redis = new RedisClient(env.REDIS_URL, { enableOfflineQueue: false });
keepConnected(redis);
const storage = createS3ObjectStore({
  endpoint: env.S3_ENDPOINT,
  region: env.S3_REGION,
  bucket: env.S3_BUCKET,
  accessKeyId: env.S3_ACCESS_KEY_ID,
  secretAccessKey: env.S3_SECRET_ACCESS_KEY,
});
const db = createDb(env.DATABASE_URL);
const server = createServer({
  port: env.API_PORT,
  db: { ping: () => pingDb(db) },
  kv: createRedisStore(redis),
  wake: createRedisWakePublisher(redis),
  storage,
  users: createUserRepository(db),
  images: createImageRepository(db),
  operations: createOperationRepository(db),
  refreshTokens: createRefreshTokenRepository(db),
  userKeys: createUserKeyRepository(db),
  jwtSecret: env.JWT_SECRET,
  handoffCipher: createHandoffCipher(env.HANDOFF_ENCRYPTION_KEY),
  keyEnvelope: createKeyEnvelope(env.KEY_ENCRYPTION_KEY),
  appOrigin: env.APP_ORIGIN,
  trustedProxies: env.TRUSTED_PROXIES,
});

console.info(`API listening on ${server.url}`);
