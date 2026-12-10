import { randomUUID } from "node:crypto";
import { expect, type Page, test } from "@playwright/test";
import { testPng } from "./png.ts";

const password = "correct horse battery staple";

async function signUp(page: Page) {
  await page.goto("/sign-up");
  await page.getByLabel("E-mail").fill(`e2e-${randomUUID()}@example.com`);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page).toHaveURL("/");
}

test("an image hidden with one user's account key is revealed by another user given only its recipe", async ({
  browser,
}, testInfo) => {
  const secret = `shared secret ${randomUUID()}`;
  const cover = { name: "cover.png", mimeType: "image/png", buffer: testPng(256, 256) };
  const stegoPath = testInfo.outputPath("keyed.png");
  // Two contexts: two separate sessions, as two people on two machines.
  const bob = await (await browser.newContext()).newPage();
  const ann = await (await browser.newContext()).newPage();
  let bobKey = "";
  let recipe = "";

  await test.step("bob creates a key", async () => {
    await signUp(bob);
    await bob.goto("/key");
    await bob.getByRole("button", { name: "Create key" }).click();
    bobKey = (await bob.getByTestId("revealed-key").textContent())?.trim() ?? "";
    expect(bobKey).toMatch(/^sk_/);
    await bob.getByLabel("I have saved this key").check();
    await bob.getByRole("button", { name: "Done" }).click();
  });

  await test.step("bob hides a message with his account key, without typing it", async () => {
    await bob.goto("/encode");
    await bob.locator('input[type="file"]').setInputFiles(cover);
    await expect(bob.getByAltText("Selected")).toBeVisible();
    await bob.getByLabel("Message").fill(secret);
    await expect(bob.getByRole("checkbox", { name: /Hide with my key/ })).toBeChecked();
    await bob.getByRole("button", { name: "Hide message" }).click();
    await expect(bob.getByText("SHA-256 matches the stored image")).toBeVisible();
    await bob.getByRole("button", { name: "Show recipe" }).click();
    recipe = (await bob.locator("code", { hasText: /^rp_/ }).textContent())?.trim() ?? "";
    expect(recipe).toMatch(/^rp_/);
    // The recipe is made from the key but does not carry it.
    expect(recipe).not.toContain(bobKey.slice(3));
    const download = bob.waitForEvent("download");
    await bob.getByRole("link", { name: "Download PNG" }).click();
    await (await download).saveAs(stegoPath);
  });

  const decode = async (withRecipe: string) => {
    await ann.goto("/decode");
    await ann.locator('input[type="file"]').setInputFiles(stegoPath);
    await expect(ann.getByAltText("Selected")).toBeVisible();
    // The decode form has no key field any more: the recipe is all a reader types.
    await expect(ann.getByLabel(/^Stego key/)).toHaveCount(0);
    await ann.getByLabel(/^Recipe/).fill(withRecipe);
    await ann.getByRole("button", { name: "Reveal message" }).click();
  };

  await test.step("ann, with no key of her own, reveals it with the recipe alone", async () => {
    await signUp(ann);
    await decode(recipe);
    await expect(ann.getByText("Message found")).toBeVisible();
    await expect(ann.locator("pre")).toHaveText(secret);
  });

  await test.step("without the recipe, ann finds nothing", async () => {
    await decode("");
    await expect(ann.getByText("No message found")).toBeVisible();
    await expect(ann.locator("pre")).toHaveCount(0);
  });

  await test.step("once bob revokes, the recipe reveals nothing", async () => {
    await bob.goto("/key");
    await bob
      .getByRole("button", { name: /Revoke/ })
      .first()
      .click();
    await bob
      .getByRole("button", { name: /Revoke/ })
      .last()
      .click();
    await expect(bob.getByText("You have no key")).toBeVisible();
    await decode(recipe);
    await expect(ann.getByText(/revoked the key this recipe came from/)).toBeVisible();
  });
});
