import { describe, expect, test } from "bun:test";
import { ApiRequestError } from "./api.ts";
import {
  KEY_INVALID_MESSAGE,
  KEY_REVOKED_MESSAGE,
  keyRefusalCode,
  keyRefusalMessage,
  keyRequestErrorMessage,
  RECIPE_INVALID_MESSAGE,
  RECIPE_REVOKED_MESSAGE,
  recipeRefusalMessage,
} from "./key-errors.ts";

const error = (status: number, code: string, retryAfter?: number) =>
  new ApiRequestError(status, code, "api text", retryAfter);

describe("keyRefusalCode", () => {
  test("recognises the two refusals of a key", () => {
    expect(keyRefusalCode(error(400, "key_invalid"))).toBe("key_invalid");
    expect(keyRefusalCode(error(403, "key_revoked"))).toBe("key_revoked");
  });

  test("ignores everything else", () => {
    expect(keyRefusalCode(error(400, "invalid_request"))).toBeNull();
    expect(keyRefusalCode(error(500, "internal"))).toBeNull();
    expect(keyRefusalCode(new Error("key_invalid"))).toBeNull();
    expect(keyRefusalCode(null)).toBeNull();
  });
});

describe("keyRefusalMessage", () => {
  test("maps each refusal to its own text", () => {
    expect(keyRefusalMessage(error(400, "key_invalid"))).toBe(KEY_INVALID_MESSAGE);
    expect(keyRefusalMessage(error(403, "key_revoked"))).toBe(KEY_REVOKED_MESSAGE);
    expect(keyRefusalMessage(error(404, "not_found"))).toBeNull();
  });

  test("the revoked text says the key was revoked", () => {
    expect(KEY_REVOKED_MESSAGE).toContain("revoked");
  });
});

describe("recipeRefusalMessage", () => {
  test("speaks of the recipe, not of a key the user never typed", () => {
    expect(recipeRefusalMessage(error(400, "key_invalid"))).toBe(RECIPE_INVALID_MESSAGE);
    expect(recipeRefusalMessage(error(403, "key_revoked"))).toBe(RECIPE_REVOKED_MESSAGE);
    expect(recipeRefusalMessage(error(404, "not_found"))).toBeNull();
  });
});

describe("keyRequestErrorMessage", () => {
  test("429 shows the Retry-After wait", () => {
    expect(keyRequestErrorMessage(error(429, "rate_limited", 120))).toBe(
      "Too many key requests. Try again in 2 minutes.",
    );
    expect(keyRequestErrorMessage(error(429, "rate_limited"))).toContain("few minutes");
  });

  test("network and session failures say what to do", () => {
    expect(keyRequestErrorMessage(error(0, "network"))).toContain("Could not reach the server");
    expect(keyRequestErrorMessage(error(401, "unauthorized"))).toContain("Sign in again");
  });

  test("key_exists and not_found point at a stale page", () => {
    expect(keyRequestErrorMessage(error(409, "key_exists"))).toContain("Reload");
    expect(keyRequestErrorMessage(error(404, "not_found"))).toContain("Reload");
  });

  test("anything else is generic and never echoes API text", () => {
    expect(keyRequestErrorMessage(error(500, "internal"))).toBe("Something went wrong. Try again.");
    expect(keyRequestErrorMessage(new Error("boom"))).toBe("Something went wrong. Try again.");
  });
});
