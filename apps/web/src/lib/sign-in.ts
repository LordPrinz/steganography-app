import { AuthResponse, type AuthUser, type LoginRequest } from "@stego/contracts";
import type { QueryClient } from "@tanstack/react-query";
import { replaceSession } from "@/hooks/use-session.ts";
import { apiPost } from "@/lib/api.ts";
import type { AuthAction } from "@/lib/auth-errors.ts";
import { type KeyCheck, verifyKey } from "@/lib/key-api.ts";

export interface SignInResult {
  user: AuthUser;
  keyCheck: KeyCheck;
}

/**
 * Registers (if asked) and signs in, then checks the optional key. The key is a parameter of this call,
 * not a mutation variable, and it is not part of the result: TanStack Query keeps both in its cache.
 */
export async function signIn(
  action: AuthAction,
  credentials: LoginRequest,
  key: string | undefined,
): Promise<SignInResult> {
  // Registering does not sign in, so the login is a second request.
  if (action === "sign-up") await apiPost("/api/v1/auth/register", credentials);
  const { user } = await apiPost("/api/v1/auth/login", credentials, AuthResponse);
  // The key is checked only once the cookies exist; a failure here must not undo the sign-in.
  const keyCheck = key ? await verifyKey(key) : { ok: true as const };
  return { user, keyCheck };
}

/**
 * Applies a finished sign-in. The key store ends up holding the verified key or nothing, so a previous
 * user's key never survives a login. Returns the key problem to show, if there is one.
 */
export function completeSignIn(
  queryClient: QueryClient,
  setKey: (key: string | null) => void,
  { user, keyCheck }: SignInResult,
  key: string | undefined,
): unknown {
  setKey(key && keyCheck.ok ? key : null);
  replaceSession(queryClient, user);
  return keyCheck.ok ? null : keyCheck.error;
}
