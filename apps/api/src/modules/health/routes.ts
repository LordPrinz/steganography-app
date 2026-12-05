import type { HealthResponse, ReadinessResponse } from "@stego/contracts";
import type { KeyValueStore } from "@stego/kv";
import type { ObjectStore } from "@stego/storage";
import pkg from "../../../package.json" with { type: "json" };
import { json } from "../../lib/http.ts";

const startedAt = performance.now();

export interface HealthDeps {
  db: { ping(): Promise<boolean> };
  kv: Pick<KeyValueStore, "ping">;
  storage: Pick<ObjectStore, "ping">;
}

export function healthRoutes({ db, kv, storage }: HealthDeps) {
  return {
    /** Liveness: the process is up. */
    "/health": {
      GET: () =>
        json<HealthResponse>({
          status: "ok",
          version: pkg.version,
          uptimeSeconds: Math.round((performance.now() - startedAt) / 1000),
        }),
    },
    /** Readiness: the dependencies the API needs answer. */
    "/health/ready": {
      GET: async () => {
        const [postgresUp, redisUp, storageUp] = await Promise.all([
          db.ping(),
          kv.ping(),
          storage.ping(),
        ]);
        const ready = postgresUp && redisUp && storageUp;
        return json<ReadinessResponse>(
          {
            status: ready ? "ready" : "unavailable",
            checks: {
              postgres: postgresUp ? "up" : "down",
              redis: redisUp ? "up" : "down",
              storage: storageUp ? "up" : "down",
            },
          },
          { status: ready ? 200 : 503 },
        );
      },
    },
  };
}
