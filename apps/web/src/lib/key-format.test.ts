import { expect, test } from "bun:test";
import { formatDateTime, keyVersionLabel } from "./key-format.ts";

test("formats a timestamp in the given time zone", () => {
  expect(formatDateTime("2026-12-04T13:05:00.000Z", "UTC")).toBe("4 Dec 2026, 13:05");
  expect(formatDateTime("2026-12-04T13:05:00.000Z", "Europe/Warsaw")).toBe("4 Dec 2026, 14:05");
});

test("does not throw on a bad timestamp", () => {
  expect(formatDateTime("not a date")).toBe("Unknown");
});

test("labels every key version status", () => {
  expect(keyVersionLabel("active")).toBe("Active");
  expect(keyVersionLabel("retired")).toBe("Retired (readable)");
  expect(keyVersionLabel("revoked")).toBe("Revoked");
});
