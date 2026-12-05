import { type AuthResponse, type AuthUser, LoginRequest, RegisterRequest } from "@stego/contracts";
import type { KeyValueStore } from "@stego/kv";
import type { BunRequest, CookieInit, Server } from "bun";
import { clientIp, ipBucket } from "../../lib/client-ip.ts";
import { type DegradationLog, degradationLog } from "../../lib/degradation.ts";
import { API_PREFIX, errorResponse, HttpError, json, parseBody } from "../../lib/http.ts";
import {
  createRateLimiter,
  enforce,
  type RateLimiter,
  type RateLimitOptions,
} from "../../lib/rate-limit.ts";
import type { AuthService, Session } from "./service.ts";

export const ACCESS_COOKIE = "access_token";
export const REFRESH_COOKIE = "refresh_token";

const MINUTE = 60_000;

/**
 * Fixed windows (ADR 0003). IPs are bucketed by `ipBucket` (IPv6 per /64). Login failures are counted
 * per e-mail and IP and only failures count, so another client's wrong guesses never get a user a 429.
 *
 * Attempts per account are different: each one takes a slot with an atomic INCR before the password is
 * checked, so a parallel burst from many IPs cannot get more than `limit` guesses per window. Past the
 * limit the account is locked for the rest of the window and even the right password gets a 429, except
 * for a known client: an (e-mail, IP bucket) pair that logged in with the right password in the last 30
 * days skips the account counter. A success never resets the counter, or the owner's logins would hand
 * an attacker a fresh budget. See docs/security-review.md for what an attacker can still do.
 */
export const AUTH_RATE_LIMITS = {
  loginIp: { name: "login-ip", limit: 20, windowMs: 15 * MINUTE },
  loginFailures: { name: "login-failures", limit: 10, windowMs: 15 * MINUTE },
  loginAccount: { name: "login-account", limit: 30, windowMs: 15 * MINUTE },
  registerIp: { name: "register-ip", limit: 5, windowMs: 60 * MINUTE },
  refreshIp: { name: "refresh-ip", limit: 60, windowMs: 15 * MINUTE },
} satisfies Record<string, RateLimitOptions>;

/** How long a successful login keeps its (e-mail, IP bucket) pair exempt from the account lock. */
const KNOWN_CLIENT_TTL_MS = 30 * 24 * 60 * MINUTE;

export interface AuthRoutesDeps {
  auth: AuthService;
  kv: KeyValueStore;
  accessTtlSeconds: number;
  refreshTtlMs: number;
  /** Secure cookies need HTTPS; true whenever the app origin is https. */
  secureCookies: boolean;
  /** Peers whose `X-Client-IP` header is believed (see `clientIp`). */
  trustedProxies: ReadonlySet<string>;
  /** Where fail-open events are reported (default: the process-wide log). */
  degraded?: DegradationLog;
}

/** The guard every protected endpoint calls: the current user, or a 401. */
export type RequireUser = (req: BunRequest) => Promise<AuthUser>;

export function createRequireUser(auth: AuthService): RequireUser {
  return async (req) => {
    const token = req.cookies.get(ACCESS_COOKIE);
    const user = token ? await auth.authenticate(token) : null;
    if (!user) throw new HttpError(401, "unauthorized", "Authentication required");
    return user;
  };
}

export function authRoutes({
  auth,
  kv,
  accessTtlSeconds,
  refreshTtlMs,
  secureCookies,
  trustedProxies,
  degraded = degradationLog,
}: AuthRoutesDeps) {
  const limiters = Object.fromEntries(
    Object.entries(AUTH_RATE_LIMITS).map(([key, options]) => [key, createRateLimiter(kv, options)]),
  ) as Record<keyof typeof AUTH_RATE_LIMITS, RateLimiter>;
  const requireUser = createRequireUser(auth);
  // Hashed, so neither the e-mail nor the IP is stored in Redis.
  const knownKey = (email: string, from: string) =>
    `login-known:${new Bun.CryptoHasher("sha256").update(JSON.stringify([email, from])).digest("hex")}`;
  const ip = (req: Request, server: Server<unknown>) =>
    ipBucket(clientIp(req, server, trustedProxies));

  // The refresh cookie only travels to the auth endpoints; the access cookie to the whole API.
  const accessCookie: CookieInit = {
    path: API_PREFIX,
    httpOnly: true,
    sameSite: "lax",
    secure: secureCookies,
  };
  const refreshCookie: CookieInit = { ...accessCookie, path: `${API_PREFIX}/auth` };

  function setSession(req: BunRequest, session: Session): Response {
    req.cookies.set(ACCESS_COOKIE, session.accessToken, {
      ...accessCookie,
      maxAge: accessTtlSeconds,
    });
    req.cookies.set(REFRESH_COOKIE, session.refreshToken, {
      ...refreshCookie,
      maxAge: Math.floor(refreshTtlMs / 1000),
    });
    return json<AuthResponse>({ user: session.user });
  }

  function clearSession(req: BunRequest): void {
    req.cookies.delete({ name: ACCESS_COOKIE, path: accessCookie.path });
    req.cookies.delete({ name: REFRESH_COOKIE, path: refreshCookie.path });
  }

  return {
    "/auth/register": {
      POST: async (req: BunRequest, server: Server<unknown>) => {
        await enforce(() => limiters.registerIp.hit(ip(req, server)));
        const { email, password } = await parseBody(req, RegisterRequest);
        await auth.register(email, password);
        return new Response(null, { status: 202 });
      },
    },

    "/auth/login": {
      POST: async (req: BunRequest, server: Server<unknown>) => {
        const from = ip(req, server);
        await enforce(() => limiters.loginIp.hit(from));
        const { email, password } = await parseBody(req, LoginRequest);
        const failureKey = JSON.stringify([email, from]);
        // Not atomic with the failure count below, which is fine: loginAccount already caps guesses.
        await enforce(() => limiters.loginFailures.peek(failureKey));
        // Only a correct password sets this key, so it cannot be obtained by guessing. Fail open: when
        // Redis is down the account counter is down too (ADR 0003).
        const known = await kv.get(knownKey(email, from)).then(
          (value) => value !== null,
          () => {
            degraded.report("rate-limit");
            return false;
          },
        );
        // Reserved before the password is checked, so concurrent requests cannot all slip under the limit.
        if (!known) await enforce(() => limiters.loginAccount.hit(email));

        const session = await auth.login(email, password);
        if (!session) {
          await limiters.loginFailures.hit(failureKey).catch(() => {
            degraded.report("rate-limit");
          });
          throw new HttpError(401, "invalid_credentials", "Invalid e-mail or password");
        }
        await kv.set(knownKey(email, from), "1", KNOWN_CLIENT_TTL_MS).catch(() => {
          degraded.report("rate-limit");
        });
        return setSession(req, session);
      },
    },

    "/auth/refresh": {
      POST: async (req: BunRequest, server: Server<unknown>) => {
        await enforce(() => limiters.refreshIp.hit(ip(req, server)));
        const token = req.cookies.get(REFRESH_COOKIE);
        const result = token ? await auth.refresh(token) : ({ status: "invalid" } as const);
        if (result.status === "ok") return setSession(req, result.session);
        // A superseded token means another tab just got fresh cookies; clearing them would log it out.
        // Returned, not thrown: Bun only attaches cookie changes to a handler's own response.
        if (result.status === "invalid") clearSession(req);
        return errorResponse(new HttpError(401, "unauthorized", "Session expired"));
      },
    },

    "/auth/logout": {
      POST: async (req: BunRequest) => {
        await auth.logout({
          accessToken: req.cookies.get(ACCESS_COOKIE) ?? undefined,
          refreshToken: req.cookies.get(REFRESH_COOKIE) ?? undefined,
        });
        clearSession(req);
        return new Response(null, { status: 204 });
      },
    },

    "/auth/me": {
      GET: async (req: BunRequest) => json<AuthResponse>({ user: await requireUser(req) }),
    },
  };
}
