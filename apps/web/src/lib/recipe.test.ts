import { expect, test } from "bun:test";
import { ApiRequestError } from "./api.ts";
import {
  ownRecipeErrorMessage,
  parseRecipeInput,
  recipeFileContent,
  recipeFilename,
} from "./recipe.ts";

const RECIPE = `rp_${"A".repeat(87)}`;
const RECEIPT = `rc_${"A".repeat(44)}`;

test("names and fills the recipe file", () => {
  expect(recipeFilename("op-1")).toBe("recipe-op-1.txt");
  expect(recipeFileContent(RECIPE)).toBe(`${RECIPE}\n`);
});

test("parses the recipe field, an older receipt included", () => {
  expect(parseRecipeInput("  \n")).toEqual({ status: "empty" });
  expect(parseRecipeInput(` ${RECIPE}\n`)).toEqual({ status: "recipe", recipe: RECIPE });
  expect(parseRecipeInput(RECEIPT)).toEqual({ status: "receipt", receipt: RECEIPT });
  expect(parseRecipeInput("rp_short")).toEqual({ status: "malformed" });
  expect(parseRecipeInput(`sk_${"A".repeat(43)}`)).toEqual({ status: "malformed" });
});

test("a refused recipe of the owner's own image blames no typed key", () => {
  expect(ownRecipeErrorMessage(new ApiRequestError(403, "key_revoked", "x"))).toContain("revoked");
  expect(ownRecipeErrorMessage(new ApiRequestError(400, "key_invalid", "x"))).toContain(
    "has no recipe",
  );
  expect(ownRecipeErrorMessage(new ApiRequestError(400, "key_invalid", "x"))).not.toContain(
    "key is not valid",
  );
});
