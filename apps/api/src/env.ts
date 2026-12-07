import { isIP } from "node:net";
import { HANDOFF_KEY_MESSAGE, isAeadKey, isHandoffKey } from "@stego/kv";
import { z } from "zod";
import { normalizeIp } from "./lib/client-ip.ts";
import { KEY_ENCRYPTION_KEY_MESSAGE } from "./modules/keys/envelope.ts";

export const Env = z
  .object({
    API_PORT: z.coerce.number().int().positive().default(4000),
    DATABASE_URL: z.url(),
    JWT_SECRET: z
      .string()
      .min(32)
      .refine((secret) => !secret.startsWith("change-me"), {
        message:
          "JWT_SECRET is still the example value; generate one with `openssl rand -base64 48`",
      }),
    APP_ORIGIN: z
      .url({ protocol: /^https?$/ })
      .default("http://localhost:3000")
      .transform((url) => new URL(url).origin),
    // Comma-separated peer addresses allowed to set X-Client-IP (the Next server behind Caddy).
    TRUSTED_PROXIES: z
      .string()
      .default("")
      .transform((list) =>
        list
          .split(",")
          .map((ip) => normalizeIp(ip.trim()))
          .filter(Boolean),
      )
      .refine((ips) => ips.every((ip) => isIP(ip)), "TRUSTED_PROXIES must list IP addresses")
      .transform((ips) => new Set(ips)),
    S3_ENDPOINT: z.url(),
    S3_REGION: z.string().default("auto"),
    S3_BUCKET: z.string().min(1),
    S3_ACCESS_KEY_ID: z.string().min(1),
    S3_SECRET_ACCESS_KEY: z.string().min(1),
    REDIS_URL: z.url({ protocol: /^rediss?$/ }),
    // Seals the stego key and messages in Redis; the API and the worker must share it.
    HANDOFF_ENCRYPTION_KEY: z.string().refine(isHandoffKey, HANDOFF_KEY_MESSAGE),
    // Seals users' stego keys in Postgres (ADR 12). The API's alone: the worker never sees a user's key.
    KEY_ENCRYPTION_KEY: z.string().refine(isAeadKey, KEY_ENCRYPTION_KEY_MESSAGE),
  })
  // One key per purpose: a leak of the Redis key must not also open the stored user keys.
  .refine((env) => env.KEY_ENCRYPTION_KEY !== env.HANDOFF_ENCRYPTION_KEY, {
    message: KEY_ENCRYPTION_KEY_MESSAGE,
    path: ["KEY_ENCRYPTION_KEY"],
  });
export type Env = z.infer<typeof Env>;

export function loadEnv(source: Record<string, string | undefined> = Bun.env): Env {
  const parsed = Env.safeParse(source);
  if (!parsed.success) {
    console.error(`Invalid environment:\n${z.prettifyError(parsed.error)}`);
    process.exit(1);
  }
  return parsed.data;
}
