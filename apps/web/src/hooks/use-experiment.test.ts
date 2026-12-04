import { describe, expect, test } from "bun:test";
import type { Experiment } from "@stego/contracts";
import { ApiRequestError } from "@/lib/api.ts";
import { consecutiveErrors, pollDelay } from "./use-experiment.ts";
import { POLL_INTERVAL_MS } from "./use-operation.ts";

const running = { status: "running" } as Experiment;
const err = (status: number) => new ApiRequestError(status, "x", "x");

describe("pollDelay", () => {
  test("polls at the base interval while running", () => {
    expect(pollDelay({ data: running, error: null, errorCount: 0 })).toBe(POLL_INTERVAL_MS);
    expect(pollDelay({ data: undefined, error: null, errorCount: 0 })).toBe(POLL_INTERVAL_MS);
  });
  test("stops when finished", () => {
    for (const status of ["succeeded", "failed"] as const) {
      expect(pollDelay({ data: { status } as Experiment, error: null, errorCount: 0 })).toBe(false);
    }
  });
  test("stops on 404 and 401", () => {
    expect(pollDelay({ data: undefined, error: err(404), errorCount: 1 })).toBe(false);
    expect(pollDelay({ data: running, error: err(401), errorCount: 1 })).toBe(false);
  });
  test("backs off on other errors, then gives up", () => {
    const delay = (n: number) => pollDelay({ data: running, error: err(503), errorCount: n });
    expect(delay(1)).toBe(2 * POLL_INTERVAL_MS);
    expect(delay(3)).toBeGreaterThan(delay(2) as number);
    expect(delay(5)).toBe(false);
  });
});

describe("consecutiveErrors", () => {
  test("a success resets the count, so errors around it do not add up", () => {
    const mark = { at: 0, errors: 0 };
    const at = (dataUpdatedAt: number, errorUpdateCount: number) =>
      consecutiveErrors(mark, { dataUpdatedAt, errorUpdateCount });
    expect(at(0, 1)).toBe(1);
    expect(at(0, 2)).toBe(2);
    expect(at(100, 2)).toBe(0); // a poll succeeded
    expect(at(100, 3)).toBe(1);
    expect(at(100, 4)).toBe(2);
  });
  test("polling survives sparse errors that would pass the limit cumulatively", () => {
    const mark = { at: 0, errors: 0 };
    let errors = 0;
    for (let poll = 1; poll <= 10; poll++) {
      errors += 1; // one error ...
      const failing = consecutiveErrors(mark, {
        dataUpdatedAt: poll - 1,
        errorUpdateCount: errors,
      });
      expect(pollDelay({ data: running, error: err(503), errorCount: failing })).not.toBe(false);
      // ... then a success
      consecutiveErrors(mark, { dataUpdatedAt: poll, errorUpdateCount: errors });
    }
  });
});
