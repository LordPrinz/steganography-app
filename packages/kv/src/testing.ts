import { createHandoffCipher, type HandoffCipher } from "./cipher.ts";
import { createMessageHandoff, type MessageHandoff } from "./handoff.ts";
import type { KeyValueStore } from "./store.ts";

/** A fixed key for tests only; never a deployment value. */
export const TEST_HANDOFF_ENCRYPTION_KEY = Buffer.from(
  Uint8Array.from({ length: 32 }, (_, i) => (i * 7 + 0x5a) & 0xff),
).toString("base64");

/** A second fixed key for tests, for the API's key envelope (ADR 12); never a deployment value. */
export const TEST_KEY_ENCRYPTION_KEY = Buffer.from(
  Uint8Array.from({ length: 32 }, (_, i) => (i * 11 + 0x21) & 0xff),
).toString("base64");

export const testHandoffCipher = (): HandoffCipher =>
  createHandoffCipher(TEST_HANDOFF_ENCRYPTION_KEY);

/** A handoff over `kv` sealed with the test key, so API-side and worker-side fakes can share one store. */
export const createTestMessageHandoff = (kv: KeyValueStore): MessageHandoff =>
  createMessageHandoff(kv, testHandoffCipher());
