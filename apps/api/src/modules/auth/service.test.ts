import { describe, expect, test } from "bun:test";
import { createMemoryRefreshTokenRepository, createMemoryUserRepository } from "@stego/db/testing";
import { createMemoryStore } from "@stego/kv";
import { createDegradationLog } from "../../lib/degradation.ts";
import { createAuthService } from "./service.ts";
import { createAccessTokens } from "./tokens.ts";

const secret = "test-secret-that-is-at-least-32-chars";
const ACCESS_TTL_SECONDS = 900;
const MARKER = 1_800_000_000;

describe("access tokens after refresh token reuse", () => {
  test("a token issued at the marker second is refused, one second later is accepted, one earlier is refused", async () => {
    let clock = (MARKER - 60) * 1000;
    const accessTokens = createAccessTokens({
      secret,
      ttlSeconds: ACCESS_TTL_SECONDS,
      now: () => clock,
    });
    const auth = createAuthService({
      users: createMemoryUserRepository(),
      refreshTokens: createMemoryRefreshTokenRepository({ reuseGraceMs: 0 }),
      kv: createMemoryStore(),
      accessTokens,
      refreshTtlMs: 7 * 24 * 3_600_000,
      accessTtlMs: ACCESS_TTL_SECONDS * 1000,
      now: () => clock,
    });
    await auth.register("ann@example.com", "correct horse battery");
    const first = await auth.login("ann@example.com", "correct horse battery");
    if (!first) throw new Error("login failed");
    const userId = first.user.id;
    const tokenAt = (second: number) => {
      clock = second * 1000;
      return accessTokens.sign(userId).token;
    };
    const before = tokenAt(MARKER - 1);
    const at = tokenAt(MARKER);
    const after = tokenAt(MARKER + 1);

    clock = MARKER * 1000;
    expect((await auth.refresh(first.refreshToken)).status).toBe("ok");
    expect((await auth.refresh(first.refreshToken)).status).toBe("invalid");

    expect(await auth.authenticate(before)).toBeNull();
    expect(await auth.authenticate(at)).toBeNull();
    expect((await auth.authenticate(after))?.id).toBe(userId);
  });
});

describe("refresh tokens while Redis is down (ADR 0003)", () => {
  const down = async () => {
    throw new Error("redis down");
  };

  function setup(lines: string[], time = { ms: MARKER * 1000 }) {
    const accessTokens = createAccessTokens({
      secret,
      ttlSeconds: ACCESS_TTL_SECONDS,
      now: () => time.ms,
    });
    const auth = createAuthService({
      users: createMemoryUserRepository(),
      refreshTokens: createMemoryRefreshTokenRepository({ reuseGraceMs: 0 }),
      kv: { get: down, set: down },
      accessTokens,
      refreshTtlMs: 7 * 24 * 3_600_000,
      accessTtlMs: ACCESS_TTL_SECONDS * 1000,
      now: () => time.ms,
      degraded: createDegradationLog({ now: () => time.ms, warn: (line) => lines.push(line) }),
    });
    return auth;
  }

  test("logout still revokes the refresh token in Postgres, and the outage is logged once", async () => {
    const lines: string[] = [];
    const time = { ms: MARKER * 1000 };
    const auth = setup(lines, time);
    await auth.register("ann@example.com", "correct horse battery");
    const session = await auth.login("ann@example.com", "correct horse battery");
    if (!session) throw new Error("login failed");

    await auth.logout({
      accessToken: session.accessToken,
      refreshToken: session.refreshToken,
    });

    expect((await auth.refresh(session.refreshToken)).status).toBe("invalid");
    expect(lines.map((l) => JSON.parse(l).kind)).toEqual(["denylist"]);

    // A minute later the authenticate path reports by itself, one line per lookup kind.
    time.ms += 60_000;
    lines.length = 0;
    // The access token fails open, which is the accepted trade-off.
    expect((await auth.authenticate(session.accessToken))?.email).toBe("ann@example.com");
    expect(lines.map((l) => JSON.parse(l).kind).sort()).toEqual(["denylist", "revoked-before"]);
    expect(lines.join("")).not.toContain("ann@example.com");
  });

  test("refresh token reuse still revokes the whole family without Redis", async () => {
    const lines: string[] = [];
    const auth = setup(lines);
    await auth.register("ann@example.com", "correct horse battery");
    const first = await auth.login("ann@example.com", "correct horse battery");
    if (!first) throw new Error("login failed");

    const rotated = await auth.refresh(first.refreshToken);
    if (rotated.status !== "ok") throw new Error("rotation failed");
    expect((await auth.refresh(first.refreshToken)).status).toBe("invalid");
    expect((await auth.refresh(rotated.session.refreshToken)).status).toBe("invalid");
    expect(lines.map((l) => JSON.parse(l).kind)).toContain("revoked-before");
  });
});
