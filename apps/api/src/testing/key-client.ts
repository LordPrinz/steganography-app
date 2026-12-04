import { expect } from "bun:test";
import { AuthResponse, IssuedKey } from "@stego/contracts";
import {
  createImageRepository,
  createRefreshTokenRepository,
  createUserKeyRepository,
  createUserRepository,
} from "@stego/db";
import type { TestDatabase } from "@stego/db/testing";
import type { ServerDeps } from "../app.ts";
import { TEST_ORIGIN } from "./server-deps.ts";

export const PASSWORD = "correct horse battery";

type Sql = NonNullable<TestDatabase["sql"]>;

/** Postgres repositories on a freshly truncated database. */
export async function postgresOverrides(sql: Sql): Promise<Partial<ServerDeps>> {
  await sql`TRUNCATE users CASCADE`;
  return {
    users: createUserRepository(sql),
    refreshTokens: createRefreshTokenRepository(sql),
    images: createImageRepository(sql),
    userKeys: createUserKeyRepository(sql),
  };
}

/** Memory repositories, plus Postgres ones (truncated per run) when a test database is configured. */
export function keyBackends(testDb: TestDatabase | undefined) {
  const backends: [string, () => Promise<Partial<ServerDeps>>][] = [["memory", async () => ({})]];
  const sql = testDb?.sql;
  if (sql) backends.push(["postgres", () => postgresOverrides(sql)]);
  return backends;
}

/** A browser stand-in for one user: keeps cookies, sends the app's Origin. */
export class Client {
  readonly cookies = new Map<string, string>();
  userId = "";

  constructor(
    readonly baseUrl: URL,
    readonly email: string,
  ) {}

  async request(method: string, path: string, init: RequestInit = {}) {
    const res = await fetch(new URL(`/api/v1${path}`, this.baseUrl), {
      ...init,
      method,
      headers: {
        origin: TEST_ORIGIN,
        cookie: [...this.cookies].map(([k, v]) => `${k}=${v}`).join("; "),
        ...init.headers,
      },
    });
    for (const header of res.headers.getSetCookie()) {
      const cookie = new Bun.Cookie(header);
      if (cookie.isExpired() || cookie.value === "") this.cookies.delete(cookie.name);
      else this.cookies.set(cookie.name, cookie.value);
    }
    return res;
  }

  async signIn() {
    const body = JSON.stringify({ email: this.email, password: PASSWORD });
    const headers = { "content-type": "application/json" };
    await this.request("POST", "/auth/register", { body, headers });
    const login = await this.request("POST", "/auth/login", { body, headers });
    this.userId = AuthResponse.parse(await login.json()).user.id;
  }

  async issue() {
    const res = await this.request("POST", "/keys");
    expect(res.status).toBe(201);
    return IssuedKey.parse(await res.json());
  }
}
