import { createHandoffCipher, type HandoffCipher } from "./cipher.ts";
import { createMessageHandoff, type MessageHandoff } from "./handoff.ts";
import type { KeyValueStore } from "./store.ts";

/** A fixed key for tests only; never a deployment value. */
export const TEST_HANDOFF_ENCRYPTION_KEY = Buffer.alloc(32, 0x5a).toString("base64");

export const testHandoffCipher = (): HandoffCipher =>
  createHandoffCipher(TEST_HANDOFF_ENCRYPTION_KEY);

/** A handoff over `kv` sealed with the test key, so API-side and worker-side fakes can share one store. */
export const createTestMessageHandoff = (kv: KeyValueStore): MessageHandoff =>
  createMessageHandoff(kv, testHandoffCipher());
