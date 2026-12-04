import { SQL } from "bun";

export function createDb(url: string): SQL {
  return new SQL(url);
}

export type Db = SQL;
export * from "./auth.ts";
export * from "./images.ts";
export * from "./jobs.ts";
export * from "./keyset.ts";
export * from "./operations.ts";
export * from "./types.ts";
export * from "./user-keys.ts";
