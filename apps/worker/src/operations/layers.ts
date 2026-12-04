import type { MethodSelection } from "@stego/contracts";
import { JobError } from "@stego/db";
import {
  CapacityExceededError,
  type ConfiguredMethod,
  CoverUnsuitableError,
  createMethod,
  hideLayered,
  InvalidKeyError,
  LayerConflictError,
  type RgbaImage,
} from "@stego/engine";

/**
 * Builds the methods of a job's selections, keyed when the job has a user key (ADR 10); parameters or a
 * key the engine rejects fail the job for good.
 */
export function buildMethods(
  selections: readonly MethodSelection[],
  key?: Uint8Array,
): ConfiguredMethod[] {
  return selections.map((selection) => {
    try {
      return createMethod(selection, key);
    } catch (error) {
      if (error instanceof RangeError || error instanceof InvalidKeyError) {
        throw new JobError("invalid_params", { cause: error });
      }
      throw error;
    }
  });
}

/**
 * Hides every layer in one image (`hideLayered`; the engine fixes the order). A message that does not
 * fit, or a layer that does not survive the others, fails the job for good with `capacity_exceeded`,
 * `layer_conflict`, or `cover_unsuitable` (a cover whose clamped pixels a method cannot embed into). The
 * error carries the index of the layer in the request, never the message.
 */
export function hideAll(
  cover: RgbaImage,
  methods: readonly ConfiguredMethod[],
  messages: readonly string[],
  /** Record the failing layer's index on the error (a request with layers); mode A and B have none. */
  { reportLayer = true }: { reportLayer?: boolean } = {},
): RgbaImage {
  try {
    return hideLayered(
      cover,
      methods.map((method, index) => ({ method, message: messages[index] as string })),
    );
  } catch (error) {
    if (error instanceof CapacityExceededError) {
      throw new JobError("capacity_exceeded", reportLayer ? { layer: error.layer } : undefined);
    }
    if (error instanceof LayerConflictError) {
      throw new JobError("layer_conflict", reportLayer ? { layer: error.layer } : undefined);
    }
    if (error instanceof CoverUnsuitableError) {
      throw new JobError("cover_unsuitable", reportLayer ? { layer: error.layer } : undefined);
    }
    throw error;
  }
}
