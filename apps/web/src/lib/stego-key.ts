import { RawKey } from "@stego/contracts";

/** What a key is: `sk_` and 43 base64url characters. Shown in helper text and format errors. */
export const KEY_LENGTH = 46;

export type KeyInput =
  | { status: "empty" }
  | { status: "valid"; key: RawKey }
  | { status: "malformed" };

/**
 * Checks what a user typed or pasted into a key field. Surrounding whitespace is dropped because keys
 * are copied from places that add it (a trailing newline, a space before the paste). Format only: the
 * server decides whether the key is the user's active one.
 */
export function parseKeyInput(value: string): KeyInput {
  const trimmed = value.trim();
  if (trimmed === "") return { status: "empty" };
  const parsed = RawKey.safeParse(trimmed);
  return parsed.success ? { status: "valid", key: parsed.data } : { status: "malformed" };
}

export const MALFORMED_KEY_MESSAGE = `That is not a stego key. A key starts with sk_ and is ${KEY_LENGTH} characters long.`;

/** The text under a key field for what the user typed so far; null while the field is empty or valid. */
export function keyFormatError(value: string): string | null {
  return parseKeyInput(value).status === "malformed" ? MALFORMED_KEY_MESSAGE : null;
}
