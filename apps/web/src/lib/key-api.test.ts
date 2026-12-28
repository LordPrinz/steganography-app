import { afterEach, describe, expect, test } from "bun:test";
import { apiError, fakeApi, json, STEGO_KEY } from "@/testing/api.ts";
import { ApiRequestError } from "./api.ts";
import {
  fetchKeyStatus,
  fetchKeyVersions,
  issueKey,
  revokeKey,
  rotateKey,
  verifyKey,
} from "./key-api.ts";

const { fetch } = globalThis;
afterEach(() => {
  globalThis.fetch = fetch;
});

const createdAt = "2026-01-01T00:00:00.000Z";
const issued = { key: STEGO_KEY, fingerprint: "0a1b2c3d", createdAt };
const ACTIVE = "/api/v1/keys/active";

describe("key API", () => {
  test("FE-43 issue, rotate and revoke call their endpoints", async () => {
    const { requests } = fakeApi({
      "POST /api/v1/keys": () => json(issued, 201),
      "POST /api/v1/keys/rotate": () => json(issued, 201),
      [`DELETE ${ACTIVE}`]: () => new Response(null, { status: 204 }),
    });
    expect(await issueKey()).toEqual(issued);
    expect(await rotateKey()).toEqual(issued);
    await revokeKey();
    expect(requests.map((r) => `${r.method} ${r.path}`)).toEqual([
      "POST /api/v1/keys",
      "POST /api/v1/keys/rotate",
      `DELETE ${ACTIVE}`,
    ]);
  });

  test("FE-44 no active key is null, any other failure is an error", async () => {
    fakeApi({ [`GET ${ACTIVE}`]: () => apiError(404, "not_found") });
    expect(await fetchKeyStatus()).toBeNull();
    fakeApi({ [`GET ${ACTIVE}`]: () => apiError(500, "internal") });
    await expect(fetchKeyStatus()).rejects.toBeInstanceOf(ApiRequestError);
  });

  test("FE-45 verifying reports a refusal instead of throwing", async () => {
    fakeApi({ "POST /api/v1/keys/verify": () => new Response(null, { status: 204 }) });
    expect(await verifyKey(STEGO_KEY)).toEqual({ ok: true });
    fakeApi({ "POST /api/v1/keys/verify": () => apiError(403, "key_revoked") });
    expect(await verifyKey(STEGO_KEY)).toMatchObject({ ok: false, error: { code: "key_revoked" } });
  });

  test("FE-46 a response that breaks the contract is rejected", async () => {
    fakeApi({ "GET /api/v1/keys": () => json({ versions: [{ id: "not-a-uuid" }] }) });
    await expect(fetchKeyVersions()).rejects.toThrow();
  });
});
