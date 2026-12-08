import type { StegoMethod } from "@stego/contracts";
import { ApiRequestError } from "@/lib/api.ts";
import { formatWait } from "@/lib/auth-errors.ts";
import { KEY_EXPIRED_MESSAGE, keyRefusalMessage } from "@/lib/key-errors.ts";
import { METHOD_INFO } from "@/lib/methods.ts";

export interface CapacityRefusal {
  needed: number;
  available: number;
  method?: StegoMethod;
  /** Index of the layer in the request. */
  layer?: number;
}

/** The sizes of a 422 `message_too_large`, or null for any other error. */
export function capacityRefusal(error: unknown): CapacityRefusal | null {
  if (!(error instanceof ApiRequestError) || error.code !== "message_too_large") return null;
  const d = (error.details ?? {}) as Record<string, unknown>;
  if (typeof d.needed !== "number" || typeof d.available !== "number") return null;
  return {
    needed: d.needed,
    available: d.available,
    method: typeof d.method === "string" ? (d.method as StegoMethod) : undefined,
    layer: typeof d.layer === "number" ? d.layer : undefined,
  };
}

/** What to tell the user when creating an operation, or uploading its image, fails. */
export function requestErrorMessage(error: unknown): string {
  if (!(error instanceof ApiRequestError)) return "Something went wrong. Try again.";
  const refusal = capacityRefusal(error);
  if (refusal) {
    const where = refusal.method ? ` for ${METHOD_INFO[refusal.method].label}` : "";
    return `The message is too long${where}: ${refusal.needed} bytes, but the image holds ${refusal.available}.`;
  }
  const keyMessage = keyRefusalMessage(error);
  if (keyMessage) return keyMessage;
  if (error.code === "key_expired") return KEY_EXPIRED_MESSAGE;
  if (error.code === "key_required") {
    return "Hiding with a key needs an account key. Create your key on the Key page first.";
  }
  if (error.status === 0) return "Could not reach the server. Check your connection and try again.";
  if (error.status === 429) {
    const wait = error.retryAfterSeconds
      ? ` Try again in ${formatWait(error.retryAfterSeconds)}.`
      : "";
    return error.code === "too_many_operations"
      ? `Too many operations in progress; wait for one to finish.${wait}`
      : `Rate limit reached.${wait || " Try again later."}`;
  }
  if (error.status === 401) return "Your session ended. Sign in again.";
  // Every other refusal of the API carries a message meant for people.
  return error.message || "Something went wrong. Try again.";
}

const JOB_ERRORS: Record<string, string> = {
  capacity_exceeded: "The message does not fit in the image.",
  layer_conflict: "The layers disturb each other too much to share this image. Try fewer layers.",
  cover_unsuitable:
    "This image is too close to pure black or white for the chosen method. Try another method or image.",
  message_expired: "The message expired before the job ran. Submit it again.",
  key_expired: KEY_EXPIRED_MESSAGE,
  source_missing: "The source image was deleted.",
  invalid_image: "The image could not be read.",
  image_too_large: "The image is too large.",
  image_too_small: "The image is too small.",
  invalid_params: "The method parameters are not valid for this image.",
  quota_exceeded: "Storage quota reached; delete some images first.",
  timeout: "The job took too long and was stopped.",
};

/** What to tell the user about a failed job, from its public error code. */
export function jobErrorMessage(code: string | null, failedLayer?: number | null): string {
  const text = (code && JOB_ERRORS[code]) ?? "The job failed. Try again.";
  return failedLayer == null ? text : `Layer ${failedLayer + 1}: ${text}`;
}
