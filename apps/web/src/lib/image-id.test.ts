import { expect, test } from "bun:test";
import { parseImageId } from "./image-id.ts";

test("parseImageId keeps UUIDs and drops everything else", () => {
  const id = "0191b0a4-7c2e-7a3b-8f1d-2a5c9e4b6d10";
  expect(parseImageId(id)).toBe(id);
  expect(parseImageId(null)).toBeNull();
  expect(parseImageId("")).toBeNull();
  expect(parseImageId("not-a-uuid")).toBeNull();
  expect(parseImageId(`${id}/../x`)).toBeNull();
});
