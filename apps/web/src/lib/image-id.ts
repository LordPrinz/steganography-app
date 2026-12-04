import { z } from "zod";

const ImageId = z.uuid();

/** An image id from the URL; anything that is not a UUID is treated as absent. */
export function parseImageId(value: string | null): string | null {
  const parsed = ImageId.safeParse(value);
  return parsed.success ? parsed.data : null;
}
