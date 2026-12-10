import { KeyErrorCode } from "@stego/contracts";
import { ApiRequestError } from "@/lib/api.ts";
import { formatWait } from "@/lib/auth-errors.ts";

export const KEY_INVALID_MESSAGE =
  "This key is not valid. Check it for a missing or extra character.";
export const KEY_REVOKED_MESSAGE =
  "This key was revoked by its owner, so nothing can be decoded with it any more.";
export const KEY_EXPIRED_MESSAGE = "The key expired before the job ran. Submit it again.";

export const RECIPE_INVALID_MESSAGE =
  "This recipe does not open anything. Check it for a missing or extra character, and that it came with this image.";
export const RECIPE_REVOKED_MESSAGE =
  "The owner revoked the key this recipe came from, so it opens nothing any more.";

/** `key_invalid` or `key_revoked` when the API refused the key itself, otherwise null. */
export function keyRefusalCode(error: unknown): KeyErrorCode | null {
  if (!(error instanceof ApiRequestError)) return null;
  const parsed = KeyErrorCode.safeParse(error.code);
  return parsed.success ? parsed.data : null;
}

/** Text for a refused key, or null when the error is about something else. */
export function keyRefusalMessage(error: unknown): string | null {
  const code = keyRefusalCode(error);
  if (code === "key_revoked") return KEY_REVOKED_MESSAGE;
  if (code === "key_invalid") return KEY_INVALID_MESSAGE;
  return null;
}

/** Text for a refused recipe or receipt on decode, or null when the error is about something else. */
export function recipeRefusalMessage(error: unknown): string | null {
  const code = keyRefusalCode(error);
  if (code === "key_revoked") return RECIPE_REVOKED_MESSAGE;
  if (code === "key_invalid") return RECIPE_INVALID_MESSAGE;
  return null;
}

/** What to tell the user when checking a key or changing it fails for a reason other than the key itself. */
export function keyRequestErrorMessage(error: unknown): string {
  if (error instanceof ApiRequestError) {
    if (error.status === 0)
      return "Could not reach the server. Check your connection and try again.";
    if (error.status === 429) {
      return error.retryAfterSeconds
        ? `Too many key requests. Try again in ${formatWait(error.retryAfterSeconds)}.`
        : "Too many key requests. Try again in a few minutes.";
    }
    if (error.status === 401) return "Your session ended. Sign in again.";
    if (error.code === "key_exists") return "You already have an active key. Reload the page.";
    if (error.code === "not_found") return "You have no active key. Reload the page.";
  }
  return "Something went wrong. Try again.";
}
