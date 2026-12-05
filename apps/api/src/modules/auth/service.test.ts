import { describe, expect, test } from "bun:test";
import { createMemoryRefreshTokenRepository, createMemoryUserRepository } from "@stego/db/testing";
import { createMemoryStore } from "@stego/kv";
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
