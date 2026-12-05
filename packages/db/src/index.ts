import { SQL } from "bun";

export function createDb(url: string): SQL {
  return new SQL(url);
}

export type Db = SQL;

/** True when the database answers a trivial query within `timeoutMs`; never throws. */
export async function pingDb(db: Db, timeoutMs = 1_000): Promise<boolean> {
  let timer: Timer | undefined;
  const timeout = new Promise<false>((resolve) => {
    timer = setTimeout(resolve, timeoutMs, false);
  });
  const answer = Promise.resolve(db`SELECT 1`).then(
    () => true,
    () => false,
  );
  try {
    return await Promise.race([answer, timeout]);
  } finally {
    clearTimeout(timer);
  }
}
export * from "./auth.ts";
export * from "./images.ts";
export * from "./jobs.ts";
export * from "./keyset.ts";
export * from "./operations.ts";
export * from "./types.ts";
export * from "./user-keys.ts";
