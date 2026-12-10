import { HttpError } from "../../lib/http.ts";
import {
  AccountKeyRequiredError,
  ExperimentImageTooLargeError,
  ExperimentImageTooSmallError,
  InvalidMethodError,
  KeyRejectedError,
  MessageTooLargeError,
  NoRecipeError,
  OperationActiveError,
  SourceNotFoundError,
  TooManyActiveOperationsError,
  TooManyVariantsError,
} from "./service.ts";

/**
 * Room for three messages (the most layers) of MAX_MESSAGE_BYTES each in the worst JSON form (every
 * control byte escaped as six characters is 384 KiB per message), plus the rest of the request.
 */
export const MAX_ENCODE_BODY_BYTES = 1280 * 1024;

/** Maps what the service refuses to the API's errors; anything else is a 500. */
export async function refuse<T>(call: Promise<T>): Promise<T> {
  try {
    return await call;
  } catch (error) {
    throw refusal(error);
  }
}

function refusal(error: unknown): unknown {
  if (error instanceof SourceNotFoundError) {
    return new HttpError(404, "image_not_found", "Image not found");
  }
  if (error instanceof NoRecipeError) {
    return new HttpError(404, "no_recipe", "This image was not hidden with your account key");
  }
  if (error instanceof KeyRejectedError) {
    return error.code === "key_revoked"
      ? new HttpError(403, "key_revoked", "This key was revoked or rotated")
      : new HttpError(400, "key_invalid", "This is not a valid key for your account");
  }
  if (error instanceof AccountKeyRequiredError) {
    return new HttpError(
      409,
      "key_required",
      "Create a key, or rotate a legacy one, on the key page before encoding",
    );
  }
  if (error instanceof InvalidMethodError) {
    return new HttpError(400, "invalid_request", "The method parameters are not valid");
  }
  if (error instanceof MessageTooLargeError) {
    return new HttpError(422, "message_too_large", "The message does not fit in the image", {
      needed: error.needed,
      available: error.available,
      ...(error.method && { method: error.method }),
      ...(error.layer !== undefined && { layer: error.layer }),
    });
  }
  if (error instanceof ExperimentImageTooLargeError) {
    return new HttpError(
      422,
      "experiment_image_too_large",
      "The image is too large for an experiment",
      { pixels: error.pixels, maxPixels: error.maxPixels },
    );
  }
  if (error instanceof ExperimentImageTooSmallError) {
    return new HttpError(
      422,
      "experiment_image_too_small",
      "The image is too small for an experiment",
      { minSide: error.minSide },
    );
  }
  if (error instanceof TooManyVariantsError) {
    return new HttpError(400, "too_many_variants", "The experiment would run too many variants", {
      variants: error.variants,
      maxVariants: error.maxVariants,
    });
  }
  if (error instanceof OperationActiveError) {
    return new HttpError(409, "operation_active", "Wait for the operation to finish first");
  }
  if (error instanceof TooManyActiveOperationsError) {
    return new HttpError(
      429,
      "too_many_operations",
      "Too many operations in progress; wait for one to finish",
      undefined,
      { "Retry-After": "5" },
    );
  }
  return error;
}
