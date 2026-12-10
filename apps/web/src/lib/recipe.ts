import { Receipt, Recipe } from "@stego/contracts";
import { keyRefusalCode } from "@/lib/key-errors.ts";
import { requestErrorMessage } from "@/lib/operation-errors.ts";

/** File name of a downloaded recipe, tied to the operation that produced it. */
export function recipeFilename(operationId: string): string {
  return `recipe-${operationId}.txt`;
}

/** The text of a downloaded recipe file: the recipe on its own line. */
export function recipeFileContent(recipe: string): string {
  return `${recipe}\n`;
}

export const MALFORMED_RECIPE_MESSAGE =
  "This is not a recipe. It starts with rp_ and has 90 characters.";

/**
 * What the user typed or pasted into the decode form's recipe field. An older receipt (`rc_`) is still
 * taken: it finds the placement of the user's own image that the app did not store (ADR 12).
 */
export type RecipeInput =
  | { status: "empty" }
  | { status: "recipe"; recipe: Recipe }
  | { status: "receipt"; receipt: Receipt }
  | { status: "malformed" };

/** Surrounding whitespace is ignored. */
export function parseRecipeInput(raw: string): RecipeInput {
  const trimmed = raw.trim();
  if (trimmed === "") return { status: "empty" };
  const recipe = Recipe.safeParse(trimmed);
  if (recipe.success) return { status: "recipe", recipe: recipe.data };
  const receipt = Receipt.safeParse(trimmed);
  return receipt.success ? { status: "receipt", receipt: receipt.data } : { status: "malformed" };
}

/** Why the owner could not get the recipe of their own image; the user typed nothing, so no key is blamed. */
export function ownRecipeErrorMessage(error: unknown): string {
  const code = keyRefusalCode(error);
  if (code === "key_revoked") {
    return "Your key was revoked, so this image has no recipe any more.";
  }
  if (code === "key_invalid") return "This image has no recipe. Hide it again with your key.";
  return requestErrorMessage(error);
}
