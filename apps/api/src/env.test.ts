import { describe, expect, test } from "bun:test";
import { TEST_HANDOFF_ENCRYPTION_KEY, TEST_KEY_ENCRYPTION_KEY } from "@stego/kv/testing";
import { Env } from "./env.ts";

const valid = {
  DATABASE_URL: "postgres://u:p@localhost:5432/db",
  JWT_SECRET: "0123456789abcdef0123456789abcdef0123456789",
  S3_ENDPOINT: "http://localhost:9000",
  S3_BUCKET: "stego",
  S3_ACCESS_KEY_ID: "k",
  S3_SECRET_ACCESS_KEY: "s",
  REDIS_URL: "redis://localhost:6379/0",
  HANDOFF_ENCRYPTION_KEY: TEST_HANDOFF_ENCRYPTION_KEY,
  KEY_ENCRYPTION_KEY: TEST_KEY_ENCRYPTION_KEY,
};

describe("env", () => {
  test("JWT_SECRET must be long and not the example value", () => {
    expect(Env.safeParse(valid).success).toBe(true);
    expect(Env.safeParse({ ...valid, JWT_SECRET: "short" }).success).toBe(false);
    const example = Env.safeParse({ ...valid, JWT_SECRET: "change-me-to-a-long-random-string" });
    expect(example.success).toBe(false);
    expect(example.error?.issues[0]?.message).toContain("openssl rand -base64 48");
  });

  test("TRUSTED_PROXIES is a normalised set of IPs, empty by default", () => {
    expect(Env.parse(valid).TRUSTED_PROXIES).toEqual(new Set());
    const parsed = Env.parse({ ...valid, TRUSTED_PROXIES: " 127.0.0.1, ::1 ,::FFFF:10.0.0.5" });
    expect(parsed.TRUSTED_PROXIES).toEqual(new Set(["127.0.0.1", "::1", "10.0.0.5"]));
    expect(Env.safeParse({ ...valid, TRUSTED_PROXIES: "next.internal" }).success).toBe(false);
  });

  test("KEY_ENCRYPTION_KEY is required, 32 real bytes, and not the handoff key", () => {
    const { KEY_ENCRYPTION_KEY: _, ...without } = valid;
    expect(Env.safeParse(without).success).toBe(false);
    expect(Env.safeParse({ ...valid, KEY_ENCRYPTION_KEY: "short" }).success).toBe(false);
    const placeholder = Buffer.alloc(32).toString("base64");
    expect(Env.safeParse({ ...valid, KEY_ENCRYPTION_KEY: placeholder }).success).toBe(false);
    const reused = Env.safeParse({ ...valid, KEY_ENCRYPTION_KEY: TEST_HANDOFF_ENCRYPTION_KEY });
    expect(reused.success).toBe(false);
    expect(reused.error?.issues[0]?.path).toEqual(["KEY_ENCRYPTION_KEY"]);
  });
});
