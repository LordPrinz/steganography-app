import { IssuedKey, KeyStatus, KeyVersionList } from "@stego/contracts";
import { ApiRequestError, apiDelete, apiGet, apiPost } from "@/lib/api.ts";

export const KEY_STATUS_PATH = "/api/v1/keys/active";
/** Cache key of the status query; the path alone would collide with a `useApiQuery` that expects a 404 to throw. */
export const KEY_STATUS_QUERY_KEY = ["keys", "active"] as const;

export const KEY_VERSIONS_PATH = "/api/v1/keys";
export const KEY_VERSIONS_QUERY_KEY = ["keys", "versions"] as const;

export type KeyCheck = { ok: true } | { ok: false; error: unknown };

/** Asks the API whether `key` is the signed-in user's active key. Never throws; the caller decides what the error means. */
export async function verifyKey(key: string): Promise<KeyCheck> {
  try {
    await apiPost("/api/v1/keys/verify", { key });
    return { ok: true };
  } catch (error) {
    return { ok: false, error };
  }
}

export const issueKey = (): Promise<IssuedKey> => apiPost("/api/v1/keys", undefined, IssuedKey);

export const rotateKey = (): Promise<IssuedKey> =>
  apiPost("/api/v1/keys/rotate", undefined, IssuedKey);

export const revokeKey = (): Promise<void> => apiDelete(KEY_STATUS_PATH);

/** The active key's status, or null when the user has none (the API answers 404). */
export async function fetchKeyStatus(): Promise<KeyStatus | null> {
  try {
    return await apiGet(KEY_STATUS_PATH, KeyStatus);
  } catch (error) {
    if (error instanceof ApiRequestError && error.status === 404) return null;
    throw error;
  }
}

/** Every version of the user's key, newest first as the API orders them. */
export async function fetchKeyVersions(): Promise<KeyVersionList["versions"]> {
  return (await apiGet(KEY_VERSIONS_PATH, KeyVersionList)).versions;
}
