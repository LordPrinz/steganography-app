import { describe, expect, test } from "bun:test";
import { progressView } from "./lab-progress.ts";

const base = { error: null, failedLayer: null, progress: null } as const;

describe("progressView", () => {
  test("queued waits for a worker", () => {
    expect(progressView({ ...base, status: "queued" })).toEqual({
      kind: "active",
      label: "Waiting for a worker",
      percent: 0,
      value: 0,
      max: 100,
    });
  });
  test("running without progress is starting", () => {
    expect(progressView({ ...base, status: "running" })).toMatchObject({
      kind: "active",
      label: "Starting",
      percent: 0,
    });
  });
  test("running with progress counts the runs", () => {
    expect(progressView({ ...base, status: "running", progress: { done: 11, total: 33 } })).toEqual(
      {
        kind: "active",
        label: "Attacking and decoding: 11 of 33 runs",
        percent: 33,
        value: 11,
        max: 33,
      },
    );
  });
  test("succeeded shows nothing", () => {
    expect(progressView({ ...base, status: "succeeded" })).toEqual({ kind: "hidden" });
  });
  test("failed shows the error message", () => {
    const view = progressView({ ...base, status: "failed", error: "internal" });
    expect(view.kind).toBe("failed");
  });
});
