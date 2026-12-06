import {
  createMemoryImageRepository,
  createMemoryOperationRepository,
  createMemoryRefreshTokenRepository,
  createMemoryUserKeyRepository,
  createMemoryUserRepository,
} from "@stego/db/testing";
import { createMemoryStore, createMemoryWake } from "@stego/kv";
import { TEST_KEY_ENCRYPTION_KEY, testHandoffCipher } from "@stego/kv/testing";
import { createMemoryObjectStore } from "@stego/storage";
import type { ServerDeps } from "../app.ts";
import { createKeyEnvelope } from "../modules/keys/envelope.ts";

export const TEST_ORIGIN = "http://localhost:3000";
export const TEST_JWT_SECRET = "test-secret-that-is-at-least-32-chars";

/** Server dependencies backed by in-memory fakes; override any of them per test. */
export function testServerDeps(overrides: Partial<ServerDeps> = {}): ServerDeps {
  return {
    port: 0,
    db: { ping: async () => true },
    kv: createMemoryStore(),
    wake: createMemoryWake(),
    storage: createMemoryObjectStore(),
    users: createMemoryUserRepository(),
    images: createMemoryImageRepository(),
    operations: createMemoryOperationRepository(),
    refreshTokens: createMemoryRefreshTokenRepository(),
    userKeys: createMemoryUserKeyRepository(),
    jwtSecret: TEST_JWT_SECRET,
    handoffCipher: testHandoffCipher(),
    keyEnvelope: createKeyEnvelope(TEST_KEY_ENCRYPTION_KEY),
    appOrigin: TEST_ORIGIN,
    trustedProxies: new Set(),
    ...overrides,
  };
}
