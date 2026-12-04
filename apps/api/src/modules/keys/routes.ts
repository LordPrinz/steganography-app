import type { IssuedKey, KeyStatus } from "@stego/contracts";
import type { KeyValueStore } from "@stego/kv";
import type { BunRequest } from "bun";
import { HttpError, json } from "../../lib/http.ts";
import { createRateLimiter, enforce, type RateLimitOptions } from "../../lib/rate-limit.ts";
import type { RequireUser } from "../auth/routes.ts";
import type { KeyService } from "./service.ts";

export const KEY_RATE_LIMITS = {
  // Per user, shared by issue, rotate and revoke: keys change rarely, and each change is a cutoff for old images.
  change: { name: "key-change-user", limit: 20, windowMs: 60 * 60_000 },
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

  return {
    "/keys": {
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

    "/keys/active": {
      GET: async (req: BunRequest): Promise<Response> => {
        const user = await requireUser(req);
        const status = await keys.status(user.id);
        if (!status) throw noActiveKey();
        return json<KeyStatus>(status, { headers: NO_STORE });
      },

      DELETE: async (req: BunRequest): Promise<Response> => {
        const user = await requireUser(req);
        await enforce(() => changeLimiter.hit(user.id));
        if (!(await keys.revoke(user.id))) throw noActiveKey();
        return new Response(null, { status: 204 });
      },
    },
  };
}
