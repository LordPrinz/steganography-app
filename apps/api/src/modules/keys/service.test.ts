import { describe, expect, test } from "bun:test";
import { createMemoryUserKeyRepository } from "@stego/db/testing";
import { TEST_KEY_ENCRYPTION_KEY } from "@stego/kv/testing";
import { createKeyEnvelope, WRAPPED_KEY_BYTES } from "./envelope.ts";
import { decodeKey, generateKey } from "./generate.ts";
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

  test("openVersion opens any user's version without writing; retired opens, revoked does not", async () => {
    const repo = createMemoryUserKeyRepository();
    const keys = createKeyService({
      keys: repo,
      envelope: createKeyEnvelope(TEST_KEY_ENCRYPTION_KEY),
    });
    const first = await keys.issue(OTHER);
    if (first.status !== "issued") throw new Error("expected a key");
    const keyId = (await repo.findActiveByUser(OTHER))?.id as string;
    const opened = await keys.openVersion(keyId);
    if (!opened.ok) throw new Error("expected the version to open");
    expect(opened.userId).toBe(OTHER);
    expect(opened.key).toEqual(decodeKey(first.key.key) as Uint8Array);
    // Opening is not a use.
    expect((await repo.findActiveByUser(OTHER))?.last_used_at).toBeNull();
    await keys.markUsed(keyId);
    expect((await repo.findActiveByUser(OTHER))?.last_used_at).toBeInstanceOf(Date);

    expect(await keys.openVersion(crypto.randomUUID())).toEqual({
      ok: false,
      error: "key_invalid",
    });
    await keys.rotate(OTHER);
    expect((await keys.openVersion(keyId)).ok).toBe(true);
    await keys.revoke(OTHER);
    expect(await keys.openVersion(keyId)).toEqual({ ok: false, error: "key_revoked" });
  });

  test("openVersion: a legacy version without an envelope opens nothing", async () => {
    const repo = createMemoryUserKeyRepository();
    const keys = createKeyService({ keys: repo });
    await keys.issue(OTHER);
    const keyId = (await repo.findActiveByUser(OTHER))?.id as string;
    expect(await keys.openVersion(keyId)).toEqual({ ok: false, error: "key_invalid" });
    await keys.rotate(OTHER);
    expect(await keys.openVersion(keyId)).toEqual({ ok: false, error: "key_revoked" });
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

describe("account key envelope (ADR 12)", () => {
  const envelope = createKeyEnvelope(TEST_KEY_ENCRYPTION_KEY);
  const setup = () => {
    const repo = createMemoryUserKeyRepository();
    return { repo, keys: createKeyService({ keys: repo, envelope }) };
  };
  const bytesOf = (raw: string) => decodeKey(raw) as Uint8Array;

  test("issue seals the key; resolveAccountKey opens the active one and marks it used", async () => {
    const { repo, keys } = setup();
    const issued = await keys.issue(USER);
    if (issued.status !== "issued") throw new Error("expected a key");
    const row = await repo.findActiveByUser(USER);
    expect(row?.wrapped_key).toHaveLength(WRAPPED_KEY_BYTES);
    // The envelope never holds the key in the clear.
    expect(
      Buffer.from(row?.wrapped_key as Uint8Array).includes(Buffer.from(bytesOf(issued.key.key))),
    ).toBe(false);

    const resolved = await keys.resolveAccountKey(USER);
    expect(resolved).toEqual({ ok: true, keyId: row?.id as string, key: bytesOf(issued.key.key) });
    expect((await repo.findActiveByUser(USER))?.last_used_at).toBeInstanceOf(Date);
  });

  test("a rotated version still resolves by id; the new one is active", async () => {
    const { repo, keys } = setup();
    const first = await keys.issue(USER);
    if (first.status !== "issued") throw new Error("expected a key");
    const oldId = (await repo.findActiveByUser(USER))?.id as string;
    const rotated = await keys.rotate(USER);
    if (rotated.status !== "rotated") throw new Error("expected a rotation");

    expect(await keys.resolveAccountKey(USER, oldId)).toEqual({
      ok: true,
      keyId: oldId,
      key: bytesOf(first.key.key),
    });
    const active = await keys.resolveAccountKey(USER);
    expect(active.ok && active.key).toEqual(bytesOf(rotated.key.key));
    // The legacy path still accepts only the active key.
    expect((await keys.verifyUserKey(USER, first.key.key)).ok).toBe(false);

    const versions = await keys.versions(USER);
    expect(versions.map((v) => v.status)).toEqual(["active", "retired"]);
    expect(versions.every((v) => v.sealed)).toBe(true);
    expect(versions[0]?.rotatedFrom).toBe(oldId);
    expect(JSON.stringify(versions)).not.toContain(rotated.key.key);
  });

  test("revoke wipes every version: each one is key_revoked afterwards", async () => {
    const { repo, keys } = setup();
    await keys.issue(USER);
    const oldId = (await repo.findActiveByUser(USER))?.id as string;
    await keys.rotate(USER);
    const newId = (await repo.findActiveByUser(USER))?.id as string;
    expect(await keys.revoke(USER)).toBe(true);

    for (const id of [oldId, newId]) {
      expect(await keys.resolveAccountKey(USER, id)).toEqual({ ok: false, error: "key_revoked" });
    }
    expect(await keys.resolveAccountKey(USER)).toEqual({ ok: false, error: "no_account_key" });
    expect((await keys.versions(USER)).map((v) => [v.status, v.sealed])).toEqual([
      ["revoked", false],
      ["revoked", false],
    ]);
  });

  test("another user's or an unknown version is key_invalid, like a made-up one", async () => {
    const { repo, keys } = setup();
    await keys.issue(USER);
    const id = (await repo.findActiveByUser(USER))?.id as string;
    expect(await keys.resolveAccountKey(OTHER, id)).toEqual({ ok: false, error: "key_invalid" });
    expect(await keys.resolveAccountKey(USER, crypto.randomUUID())).toEqual({
      ok: false,
      error: "key_invalid",
    });
    expect(await keys.resolveAccountKey(OTHER)).toEqual({ ok: false, error: "no_account_key" });
  });

  test("a legacy key (no envelope) is no account key; an envelope moved to another row does not open", async () => {
    const repo = createMemoryUserKeyRepository();
    const legacy = createKeyService({ keys: repo });
    await legacy.issue(USER);
    const keys = createKeyService({ keys: repo, envelope });
    expect(await keys.resolveAccountKey(USER)).toEqual({ ok: false, error: "no_account_key" });
    const legacyId = (await repo.findActiveByUser(USER))?.id as string;
    expect(await keys.resolveAccountKey(USER, legacyId)).toEqual({
      ok: false,
      error: "key_invalid",
    });
    expect((await keys.versions(USER))[0]).toMatchObject({ status: "active", sealed: false });

    // The AAD names user and row: a sealed key copied to another user's row is refused loudly.
    const sealed = await envelope.wrap(USER, "row-a", new Uint8Array(32).fill(7));
    expect(await envelope.unwrap(USER, "row-a", sealed)).toEqual(new Uint8Array(32).fill(7));
    expect(await envelope.unwrap(OTHER, "row-a", sealed)).toBeNull();
    expect(await envelope.unwrap(USER, "row-b", sealed)).toBeNull();
  });
});

describe("revoke racing resolveAccountKey", () => {
  test("an envelope wiped while it was being opened is not handed out", async () => {
    const repo = createMemoryUserKeyRepository();
    const envelope = createKeyEnvelope(TEST_KEY_ENCRYPTION_KEY);
    const racing = {
      ...envelope,
      async unwrap(userId: string, keyId: string, wrapped: Uint8Array) {
        const key = await envelope.unwrap(userId, keyId, wrapped);
        await repo.revokeActive(userId);
        return key;
      },
    };
    const keys = createKeyService({ keys: repo, envelope: racing });
    await keys.issue(USER);
    const id = (await repo.findActiveByUser(USER))?.id as string;
    expect(await keys.resolveAccountKey(USER, id)).toEqual({ ok: false, error: "key_revoked" });
  });
});
