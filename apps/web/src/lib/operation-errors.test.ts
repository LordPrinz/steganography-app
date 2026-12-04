import { describe, expect, test } from "bun:test";
import { ApiRequestError } from "./api.ts";
import { capacityRefusal, jobErrorMessage, requestErrorMessage } from "./operation-errors.ts";

const tooLarge = new ApiRequestError(
  422,
  "message_too_large",
  "The message does not fit in the image",
  undefined,
  { needed: 900, available: 500, method: "dwt-qim", layer: 1 },
);

describe("capacityRefusal", () => {
  test("reads the sizes, method and layer of a 422", () => {
    expect(capacityRefusal(tooLarge)).toEqual({
      needed: 900,
      available: 500,
      method: "dwt-qim",
      layer: 1,
    });
  });

  test("is null for other errors or malformed details", () => {
    expect(capacityRefusal(new ApiRequestError(400, "invalid_request", "x"))).toBeNull();
    expect(
      capacityRefusal(new ApiRequestError(422, "message_too_large", "x", undefined, "junk")),
    ).toBeNull();
    expect(capacityRefusal(new Error("x"))).toBeNull();
  });
});

describe("requestErrorMessage", () => {
  test("422 names the sizes and the method", () => {
    expect(requestErrorMessage(tooLarge)).toBe(
      "The message is too long for DWT (QIM): 900 bytes, but the image holds 500.",
    );
  });

  test("429 tells apart the rate limit and the active-operations cap", () => {
    expect(requestErrorMessage(new ApiRequestError(429, "rate_limited", "x", 120))).toBe(
      "Rate limit reached. Try again in 2 minutes.",
    );
    expect(requestErrorMessage(new ApiRequestError(429, "rate_limited", "x"))).toBe(
      "Rate limit reached. Try again later.",
    );
    expect(requestErrorMessage(new ApiRequestError(429, "too_many_operations", "x", 5))).toBe(
      "Too many operations in progress; wait for one to finish. Try again in 5 seconds.",
    );
  });

  test("other API errors show their own message", () => {
    expect(requestErrorMessage(new ApiRequestError(415, "unsupported_image", "Upload a PNG"))).toBe(
      "Upload a PNG",
    );
    expect(requestErrorMessage(new ApiRequestError(0, "network", "x"))).toMatch(/reach the server/);
    expect(requestErrorMessage(new Error("boom"))).toBe("Something went wrong. Try again.");
  });
});

test("jobErrorMessage maps codes and names the failed layer", () => {
  expect(jobErrorMessage("message_expired")).toMatch(/expired/);
  expect(jobErrorMessage("layer_conflict", 2)).toMatch(/^Layer 3: /);
  expect(jobErrorMessage("cover_unsuitable", 0)).toMatch(/^Layer 1: .*black or white/);
  expect(jobErrorMessage("something_new")).toBe("The job failed. Try again.");
  expect(jobErrorMessage(null)).toBe("The job failed. Try again.");
});

describe("key errors", () => {
  test("requestErrorMessage explains a refused key", () => {
    expect(requestErrorMessage(new ApiRequestError(400, "key_invalid", "api text"))).toContain(
      "not valid for your account",
    );
    expect(requestErrorMessage(new ApiRequestError(403, "key_revoked", "api text"))).toContain(
      "revoked or rotated",
    );
  });

  test("requestErrorMessage covers an expired key", () => {
    expect(requestErrorMessage(new ApiRequestError(410, "key_expired", "api text"))).toBe(
      "The key expired before the job ran. Submit it again.",
    );
  });

  test("jobErrorMessage keeps the key_expired text", () => {
    expect(jobErrorMessage("key_expired")).toBe(
      "The key expired before the job ran. Submit it again.",
    );
  });
});
