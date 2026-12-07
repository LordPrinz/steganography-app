import { describe, expect, test } from "bun:test";
import { createMemoryUserKeyRepository } from "@stego/db/testing";
import { generateKey } from "./generate.ts";
import { createKeyService } from "./service.ts";

const USER = crypto.randomUUID();
const OTHER = crypto.randomUUID();

describe("key service", () => {
  test("issue, then a second issue reports the active key", async () => {
    const keys = createKeyService({ keys: createMemoryUserKeyRepository() });
    const first = await keys.issue(USER);
    expect(first.status).toBe("issued");
    expect(await keys.issue(USER)).toEqual({ status: "has_active" });
  });

  test("verifyUserKey accepts the active key and is owner-scoped", async () => {
    const keys = createKeyService({ keys: createMemoryUserKeyRepository() });
    const issued = await keys.issue(USER);
    if (issued.status !== "issued") throw new Error("expected a key");
    const ok = await keys.verifyUserKey(USER, issued.key.key);
    expect(ok.ok).toBe(true);
    expect(await keys.verifyUserKey(OTHER, issued.key.key)).toEqual({
      ok: false,
      error: "key_invalid",
    });
  });

  test("checkIssuedKey accepts any issued key whoever owns it, and refuses revoked or unknown ones", async () => {
    const repo = createMemoryUserKeyRepository();
    const keys = createKeyService({ keys: repo });
    const issued = await keys.issue(OTHER);
    if (issued.status !== "issued") throw new Error("expected a key");
    const ok = await keys.checkIssuedKey(issued.key.key);
    if (!ok.ok) throw new Error("expected the key to be accepted");
    // A check is not a use: last_used_at changes only through markUsed.
    expect((await repo.findActiveByUser(OTHER))?.last_used_at).toBeNull();
    await keys.markUsed(ok.keyId);
    expect((await repo.findActiveByUser(OTHER))?.last_used_at).toBeInstanceOf(Date);

    expect(await keys.checkIssuedKey("nonsense")).toEqual({ ok: false, error: "key_invalid" });
    expect(await keys.checkIssuedKey(generateKey().raw)).toEqual({
      ok: false,
      error: "key_invalid",
    });
    await keys.revoke(OTHER);
    expect(await keys.checkIssuedKey(issued.key.key)).toEqual({ ok: false, error: "key_revoked" });
  });

  test("malformed and unknown keys are key_invalid", async () => {
    const keys = createKeyService({ keys: createMemoryUserKeyRepository() });
    await keys.issue(USER);
    expect(await keys.verifyUserKey(USER, "nonsense")).toEqual({ ok: false, error: "key_invalid" });
    expect(await keys.verifyUserKey(USER, generateKey().raw)).toEqual({
      ok: false,
      error: "key_invalid",
    });
  });

  test("a rotated or revoked key is key_revoked", async () => {
    const keys = createKeyService({ keys: createMemoryUserKeyRepository() });
    const first = await keys.issue(USER);
    if (first.status !== "issued") throw new Error("expected a key");
    const rotated = await keys.rotate(USER);
    if (rotated.status !== "rotated") throw new Error("expected a rotation");
    expect(rotated.key.key).not.toBe(first.key.key);
    expect(await keys.verifyUserKey(USER, first.key.key)).toEqual({
      ok: false,
      error: "key_revoked",
    });
    expect((await keys.verifyUserKey(USER, rotated.key.key)).ok).toBe(true);

    expect(await keys.revoke(USER)).toBe(true);
    expect(await keys.revoke(USER)).toBe(false);
    expect(await keys.verifyUserKey(USER, rotated.key.key)).toEqual({
      ok: false,
      error: "key_revoked",
    });
  });

  test("rotate without an active key", async () => {
    const keys = createKeyService({ keys: createMemoryUserKeyRepository() });
    expect(await keys.rotate(USER)).toEqual({ status: "no_active" });
  });

  test("retries once when the generated hash is taken", async () => {
    const repo = createMemoryUserKeyRepository();
    const taken = generateKey();
    await repo.issue(OTHER, taken.hash);
    const fresh = generateKey();
    const queue = [taken, fresh];
    const keys = createKeyService({ keys: repo, generate: () => queue.shift() as never });
    const issued = await keys.issue(USER);
    expect(issued.status === "issued" && issued.key.key).toBe(fresh.raw);
  });

  test("gives up when the hash is taken twice", async () => {
    const repo = createMemoryUserKeyRepository();
    const taken = generateKey();
    await repo.issue(OTHER, taken.hash);
    const keys = createKeyService({ keys: repo, generate: () => taken });
    await expect(keys.issue(USER)).rejects.toThrow();
  });

  test("status holds no key material", async () => {
    const keys = createKeyService({ keys: createMemoryUserKeyRepository() });
    const issued = await keys.issue(USER);
    if (issued.status !== "issued") throw new Error("expected a key");
    const status = await keys.status(USER);
    expect(Object.keys(status ?? {}).sort()).toEqual(["createdAt", "fingerprint", "lastUsedAt"]);
    expect(JSON.stringify(status)).not.toContain(issued.key.key);
  });

  test("markUsed is throttled: a second verify does not move lastUsedAt", async () => {
    const keys = createKeyService({ keys: createMemoryUserKeyRepository() });
    const issued = await keys.issue(USER);
    if (issued.status !== "issued") throw new Error("expected a key");
    expect((await keys.status(USER))?.lastUsedAt).toBeNull();
    await keys.verifyUserKey(USER, issued.key.key);
    const first = (await keys.status(USER))?.lastUsedAt;
    expect(first).not.toBeNull();
    await Bun.sleep(5);
    await keys.verifyUserKey(USER, issued.key.key);
    expect((await keys.status(USER))?.lastUsedAt).toBe(first as string);
  });

  test("checkUserKey gives the verdict without touching lastUsedAt", async () => {
    const keys = createKeyService({ keys: createMemoryUserKeyRepository() });
    const issued = await keys.issue(USER);
    if (issued.status !== "issued") throw new Error("expected a key");
    expect((await keys.checkUserKey(USER, issued.key.key)).ok).toBe(true);
    expect((await keys.checkUserKey(USER, "nonsense")).ok).toBe(false);
    expect((await keys.status(USER))?.lastUsedAt).toBeNull();
  });

  test("concurrent issue yields one key and one has_active", async () => {
    const keys = createKeyService({ keys: createMemoryUserKeyRepository() });
    const results = await Promise.all([keys.issue(USER), keys.issue(USER)]);
    expect(results.map((r) => r.status).sort()).toEqual(["has_active", "issued"]);
  });
});
