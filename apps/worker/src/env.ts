import { HANDOFF_KEY_MESSAGE, isHandoffKey } from "@stego/kv";
import { z } from "zod";

const Env = z.object({
  DATABASE_URL: z.url(),
  S3_ENDPOINT: z.url(),
  S3_REGION: z.string().default("auto"),
  S3_BUCKET: z.string().min(1),
  S3_ACCESS_KEY_ID: z.string().min(1),
  S3_SECRET_ACCESS_KEY: z.string().min(1),
  REDIS_URL: z.url({ protocol: /^rediss?$/ }),
  // Seals the stego key and messages in Redis; the API and the worker must share it.
  HANDOFF_ENCRYPTION_KEY: z.string().refine(isHandoffKey, HANDOFF_KEY_MESSAGE),
  WORKER_POLL_INTERVAL_MS: z.coerce.number().int().positive().max(60_000).default(1_000),
  WORKER_JOB_TIMEOUT_MS: z.coerce
    .number()
    .int()
    .positive()
    .max(2 ** 31 - 1)
    .default(10 * 60_000),
  // Touched every few seconds; the container healthcheck fails when it goes stale (infra/Dockerfile.server).
  WORKER_HEARTBEAT_FILE: z.string().min(1).default("/tmp/worker-heartbeat"),
  WORKER_HEARTBEAT_INTERVAL_MS: z.coerce.number().int().positive().max(60_000).default(10_000),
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
