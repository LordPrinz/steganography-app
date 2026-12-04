import { expect, test } from "bun:test";
import { historyPath, readFilters } from "./history-filters.ts";

test("readFilters keeps known values and drops the rest", () => {
  expect(readFilters(new URLSearchParams("type=decode&method=auto&status=failed"))).toEqual({
    type: "decode",
    method: "auto",
    status: "failed",
  });
  expect(readFilters(new URLSearchParams("method=dwt-qim"))).toEqual({ method: "dwt-qim" });
  expect(readFilters(new URLSearchParams("type=nope&method=x&status=done&other=1"))).toEqual({});
});

test("historyPath builds the query with filters and cursor", () => {
  expect(historyPath({}, null)).toBe("/api/v1/operations?limit=20");
  expect(historyPath({ type: "encode", method: "lsb", status: "succeeded" }, "abc+/=")).toBe(
    "/api/v1/operations?limit=20&type=encode&method=lsb&status=succeeded&cursor=abc%2B%2F%3D",
  );
});
