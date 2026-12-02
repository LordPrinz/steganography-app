import { expect, test } from "bun:test";
import { sameOriginImageUrl } from "./storage-url.ts";

const origin = "http://localhost:9000";

test("a presigned URL of the storage origin goes through /storage with its query intact", () => {
  const url =
    "http://localhost:9000/stego/users/u/i.png?X-Amz-Credential=stego%2F20261202%2Fauto%2Fs3&X-Amz-Signature=ab";
  expect(sameOriginImageUrl(url, origin)).toBe(
    "/storage/stego/users/u/i.png?X-Amz-Credential=stego%2F20261202%2Fauto%2Fs3&X-Amz-Signature=ab",
  );
});

test("other origins, bad URLs and a missing setting are left alone", () => {
  expect(sameOriginImageUrl("https://cdn.example.com/a.png", origin)).toBe(
    "https://cdn.example.com/a.png",
  );
  expect(sameOriginImageUrl("http://localhost:9001/a.png", origin)).toBe(
    "http://localhost:9001/a.png",
  );
  expect(sameOriginImageUrl("not a url", origin)).toBe("not a url");
  expect(sameOriginImageUrl("http://localhost:9000/a.png", "")).toBe("http://localhost:9000/a.png");
});
