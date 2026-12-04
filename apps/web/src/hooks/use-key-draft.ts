"use client";

import { useState } from "react";
import { useStegoKey } from "@/components/keys/key-provider.tsx";
import { type KeyInput, MALFORMED_KEY_MESSAGE, parseKeyInput } from "@/lib/stego-key.ts";

/**
 * The key field of an encode or decode form. It starts with the key remembered for this tab and can be
 * edited without changing what is remembered. A malformed key blocks the form; the message shows once the
 * user has left the field, or the whole key is in, so half-typed keys are not flagged.
 */
export function useKeyDraft() {
  const { key } = useStegoKey();
  const [value, setValue] = useState(key ?? "");
  const [touched, setTouched] = useState(false);
  const input: KeyInput = parseKeyInput(value);
  return {
    value,
    setValue,
    input,
    blocked: input.status === "malformed",
    /** The key to send, or undefined for none. */
    key: input.status === "valid" ? input.key : undefined,
    formatError: input.status === "malformed" && touched ? MALFORMED_KEY_MESSAGE : null,
    markTouched: () => setTouched(true),
  };
}
