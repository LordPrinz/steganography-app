import {
  type IssuedKey,
  type KeyStatus,
  KeyVerifyRequest,
  type KeyVersionList,
} from "@stego/contracts";
import type { KeyValueStore } from "@stego/kv";
import type { BunRequest } from "bun";
import { HttpError, json, parseBody } from "../../lib/http.ts";
import { createRateLimiter, enforce, type RateLimitOptions } from "../../lib/rate-limit.ts";
import type { RequireUser } from "../auth/routes.ts";
import type { KeyService } from "./service.ts";

export const KEY_RATE_LIMITS = {
  // Per user, shared by issue, rotate and revoke: keys change rarely, and each change is a cutoff for old images.
  change: { name: "key-change-user", limit: 20, windowMs: 60 * 60_000 },
  // Per user: one check per sign-in is normal. The key has 256 random bits, so the limit is about cost, not guessing.
  verify: { name: "key-verify-user", limit: 30, windowMs: 10 * 60_000 },
} satisfies Record<string, RateLimitOptions>;

export interface KeyRoutesDeps {
  keys: KeyService;
  kv: KeyValueStore;
  requireUser: RequireUser;
}

// A response with a raw key must never be cached or replayed by a proxy or the browser.
const NO_STORE = { "Cache-Control": "no-store" };

const noActiveKey = () => new HttpError(404, "not_found", "No active key");

/**
 * Key delivery (ADR 10): the raw key is in exactly one response. If that response is lost after the
 * insert, the user rotates: the key is replaced and the lost one never worked for anything.
 */
export function keyRoutes({ keys, kv, requireUser }: KeyRoutesDeps) {
  const changeLimiter = createRateLimiter(kv, KEY_RATE_LIMITS.change);
  const verifyLimiter = createRateLimiter(kv, KEY_RATE_LIMITS.verify);

  return {
    "/keys": {
      // Every version with its status (ADR 12); fingerprints and dates only, never key material.
      GET: async (req: BunRequest): Promise<Response> => {
        const user = await requireUser(req);
        return json<KeyVersionList>(
          { versions: await keys.versions(user.id) },
          { headers: NO_STORE },
        );
      },

      POST: async (req: BunRequest): Promise<Response> => {
        const user = await requireUser(req);
        await enforce(() => changeLimiter.hit(user.id));
        const result = await keys.issue(user.id);
        if (result.status === "has_active") {
          throw new HttpError(409, "key_exists", "An active key already exists; rotate it instead");
        }
        return json<IssuedKey>(result.key, { status: 201, headers: NO_STORE });
      },
    },

    "/keys/rotate": {
      POST: async (req: BunRequest): Promise<Response> => {
        const user = await requireUser(req);
        await enforce(() => changeLimiter.hit(user.id));
        const result = await keys.rotate(user.id);
        if (result.status === "no_active") throw noActiveKey();
        return json<IssuedKey>(result.key, { headers: NO_STORE });
      },
    },

    // Lets the sign-in form tell a user right away whether a key they typed is their active one.
    // Answers about the caller's own keys only; the body is never echoed or logged.
    "/keys/verify": {
      POST: async (req: BunRequest): Promise<Response> => {
        const user = await requireUser(req);
        await enforce(() => verifyLimiter.hit(user.id));
        const { key } = await parseBody(req, KeyVerifyRequest);
        const result = await keys.checkUserKey(user.id, key);
        if (result.ok) return new Response(null, { status: 204, headers: NO_STORE });
        throw result.error === "key_revoked"
          ? new HttpError(403, "key_revoked", "This key was revoked or rotated")
          : new HttpError(400, "key_invalid", "This is not a valid key for your account");
      },
    },

    "/keys/active": {
      GET: async (req: BunRequest): Promise<Response> => {
        const user = await requireUser(req);
        const status = await keys.status(user.id);
        if (!status) throw noActiveKey();
        return json<KeyStatus>(status, { headers: NO_STORE });
      },

      // Revoke is the hard cutoff (ADR 12): the active key stops working and every version's envelope is
      // wiped, so no image of the account can be decoded through the app any more.
      DELETE: async (req: BunRequest): Promise<Response> => {
        const user = await requireUser(req);
        await enforce(() => changeLimiter.hit(user.id));
        if (!(await keys.revoke(user.id))) throw noActiveKey();
        return new Response(null, { status: 204 });
      },
    },
  };
}
