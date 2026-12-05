import { MAX_MESSAGE_BYTES } from "@stego/engine";
import type { HandoffCipher } from "./cipher.ts";
import type { KeyValueStore } from "./store.ts";

/** How long a message to hide waits for the worker. */
export const MESSAGE_TTL_MS = 15 * 60_000;
/** How long a revealed message stays readable after a decode finishes. */
export const REVEALED_TTL_MS = 5 * 60_000;

/** Most messages one operation hands over: one per layer of a layered embedding. */
export const MAX_HANDOFF_MESSAGES = 3;

/** What a decode found, by method id. */
export type RevealedMessages = Readonly<Record<string, string>>;

/**
 * The hidden messages cross between API and worker through Redis only, never through Postgres or the
 * logs (ADR 3), and sit in Redis sealed with AES-256-GCM (ADR 3, #97): the stored value is
 * base64url(iv || ciphertext || tag) and its AAD is the Redis key name, which carries the operation id and
 * what the value is, so it cannot be replayed under another operation or another field. One entry holds
 * all the messages of an operation (one per layer, in request order) as a JSON array. Keys are built from
 * the operation id alone, so no user input reaches a key name.
 */
export interface MessageHandoff {
  /**
   * API, inbound: leaves the messages for the worker. Rejects none or more than `MAX_HANDOFF_MESSAGES`,
   * and any one over `MAX_MESSAGE_BYTES`. The caller must first check that the operation belongs to the
   * current user; the id is no authorisation.
   */
  putMessages(operationId: string, messages: readonly string[], ttlMs?: number): Promise<void>;
  /** Worker, inbound: null once the messages expired or were deleted. */
  getMessages(operationId: string): Promise<string[] | null>;
  /**
   * API, inbound: leaves the raw 32-byte user key of a keyed operation for the worker (ADR 10), under
   * `op:{id}:key` with the message's TTL. Rejects any other length. Same authorisation rule as the messages.
   */
  putKey(operationId: string, key: Uint8Array, ttlMs?: number): Promise<void>;
  /** Worker, inbound: null once the key expired or was deleted, or when the stored value is not a 32-byte key. */
  getKey(operationId: string): Promise<Uint8Array | null>;
  /** Drops the messages and the key once the job is in a final state, or was never created. */
  deleteMessage(operationId: string): Promise<void>;
  /** Worker, outbound: leaves what a decode found, by method id, for the user to fetch. */
  putRevealed(operationId: string, revealed: RevealedMessages, ttlMs?: number): Promise<void>;
  /**
   * API, outbound: null once the revealed messages expired. The caller must first check that the
   * operation belongs to the current user; the id is unguessable but no authorisation check.
   */
  getRevealed(operationId: string): Promise<RevealedMessages | null>;
  /** API: drops revealed messages at once, e.g. when their operation is deleted. */
  deleteRevealed(operationId: string): Promise<void>;
}

function assertSize(message: string): void {
  // Redis stores UTF-8, so count encoded bytes the way the codec does.
  if (new TextEncoder().encode(message).byteLength > MAX_MESSAGE_BYTES) {
    throw new RangeError(`Message is longer than ${MAX_MESSAGE_BYTES} bytes`);
  }
}

/** The shape `putMessages` writes: 1 to `MAX_HANDOFF_MESSAGES` strings, each within the byte limit. */
const isMessages = (value: unknown): value is string[] =>
  Array.isArray(value) &&
  value.length >= 1 &&
  value.length <= MAX_HANDOFF_MESSAGES &&
  value.every(
    (item) =>
      typeof item === "string" && new TextEncoder().encode(item).byteLength <= MAX_MESSAGE_BYTES,
  );

const isStringRecord = (value: unknown): value is Record<string, string> =>
  typeof value === "object" &&
  value !== null &&
  !Array.isArray(value) &&
  Object.values(value).every((item) => typeof item === "string");

/** A damaged or foreign value reads as absent, like an expired one. */
function parse<T>(raw: string | null, valid: (value: unknown) => value is T): T | null {
  if (raw === null) return null;
  try {
    const value: unknown = JSON.parse(raw);
    return valid(value) ? value : null;
  } catch {
    return null;
  }
}

const KEY_BYTES = 32;

/** Which stored field would not open. Never the key name, operation id or value. */
export type UnreadableKind = "message" | "key" | "revealed";

export const UNREADABLE_LOG_INTERVAL_MS = 60_000;

export interface HandoffOptions {
  now?: () => number;
  warn?: (line: string) => void;
  intervalMs?: number;
}

export function createMessageHandoff(
  kv: KeyValueStore,
  cipher: HandoffCipher,
  {
    now = Date.now,
    warn = (line: string) => console.warn(line),
    intervalMs = UNREADABLE_LOG_INTERVAL_MS,
  }: HandoffOptions = {},
): MessageHandoff {
  const last = new Map<UnreadableKind, { at: number; suppressed: number }>();
  /** One line per field kind and window: a wrong key on a deploy would otherwise log once per operation. */
  const reportUnreadable = (kind: UnreadableKind) => {
    const t = now();
    const seen = last.get(kind);
    if (seen && t - seen.at < intervalMs) {
      seen.suppressed++;
      return;
    }
    last.set(kind, { at: t, suppressed: 0 });
    warn(
      JSON.stringify({
        level: "warn",
        event: "handoff_unreadable",
        kind,
        suppressed: seen?.suppressed ?? 0,
      }),
    );
  };
  const messageKey = (id: string) => `op:${id}:message`;
  const userKey = (id: string) => `op:${id}:key`;
  const revealedKey = (id: string) => `op:${id}:revealed`;
  const put = async (key: string, plaintext: string, ttlMs: number) =>
    kv.set(key, await cipher.seal(plaintext, key), ttlMs);
  /** Null for absent; also null, with a warning, for a value that is there but does not open. */
  const get = async (key: string, kind: UnreadableKind) => {
    const stored = await kv.get(key);
    if (stored === null) return null;
    const plain = await cipher.open(stored, key);
    if (plain === null) reportUnreadable(kind);
    return plain;
  };

  return {
    async putMessages(operationId, messages, ttlMs = MESSAGE_TTL_MS) {
      if (messages.length < 1 || messages.length > MAX_HANDOFF_MESSAGES) {
        throw new RangeError(`Expected 1 to ${MAX_HANDOFF_MESSAGES} messages`);
      }
      for (const message of messages) assertSize(message);
      await put(messageKey(operationId), JSON.stringify(messages), ttlMs);
    },
    async getMessages(operationId) {
      return parse(await get(messageKey(operationId), "message"), isMessages);
    },
    async putKey(operationId, key, ttlMs = MESSAGE_TTL_MS) {
      if (key.length !== KEY_BYTES) throw new RangeError(`A key is ${KEY_BYTES} bytes`);
      await put(userKey(operationId), Buffer.from(key).toString("base64url"), ttlMs);
    },
    async getKey(operationId) {
      const raw = await get(userKey(operationId), "key");
      if (raw === null) return null;
      const key = Buffer.from(raw, "base64url");
      return key.length === KEY_BYTES && key.toString("base64url") === raw
        ? new Uint8Array(key)
        : null;
    },
    async deleteMessage(operationId) {
      await Promise.all([kv.del(messageKey(operationId)), kv.del(userKey(operationId))]);
    },
    async putRevealed(operationId, revealed, ttlMs = REVEALED_TTL_MS) {
      for (const message of Object.values(revealed)) assertSize(message);
      await put(revealedKey(operationId), JSON.stringify(revealed), ttlMs);
    },
    async getRevealed(operationId) {
      return parse(await get(revealedKey(operationId), "revealed"), isStringRecord);
    },
    deleteRevealed: (operationId) => kv.del(revealedKey(operationId)),
  };
}
