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

test("a message hidden with one user's key is revealed by another user who was given that key", async ({
  browser,
}, testInfo) => {
  const secret = `shared secret ${randomUUID()}`;
  const cover = { name: "cover.png", mimeType: "image/png", buffer: testPng(256, 256) };
  const stegoPath = testInfo.outputPath("keyed.png");
  // Two contexts: two separate sessions, as two people on two machines.
  const bob = await (await browser.newContext()).newPage();
  const ann = await (await browser.newContext()).newPage();
  let bobKey = "";

  await test.step("bob creates a key", async () => {
    await signUp(bob);
    await bob.goto("/key");
    await bob.getByRole("button", { name: "Create key" }).click();
    bobKey = (await bob.getByTestId("revealed-key").textContent())?.trim() ?? "";
    expect(bobKey).toMatch(/^sk_/);
    await bob.getByLabel("I have saved this key").check();
    await bob.getByRole("button", { name: "Done" }).click();
  });

  await test.step("bob hides a message with his key and downloads the image", async () => {
    // A client-side navigation: a full load would forget the key, which lives in this tab's memory only.
    await bob.getByRole("link", { name: "Encode" }).first().click();
    await expect(bob).toHaveURL("/encode");
    await bob.locator('input[type="file"]').setInputFiles(cover);
    await expect(bob.getByAltText("Selected")).toBeVisible();
    await bob.getByLabel("Message").fill(secret);
    // The key page remembered the key for this tab, so the form starts keyed and filled in.
    const keyed = bob.getByRole("checkbox", { name: /Hide with my key/ });
    await expect(keyed).toBeChecked();
    await expect(bob.getByLabel(/^Stego key/)).toHaveValue(bobKey);
    // Unticking hides the field: the message would go out without a key.
    await keyed.uncheck();
    await expect(bob.getByLabel(/^Stego key/)).toHaveCount(0);
    await keyed.check();
    await bob.getByRole("button", { name: "Hide message" }).click();
    await expect(bob.getByText("SHA-256 matches the stored image")).toBeVisible();
    const download = bob.waitForEvent("download");
    await bob.getByRole("link", { name: "Download PNG" }).click();
    await (await download).saveAs(stegoPath);
  });

  await test.step("ann, with no key of her own, reveals it with bob's key", async () => {
    await signUp(ann);
    await ann.goto("/decode");
    await ann.locator('input[type="file"]').setInputFiles(stegoPath);
    await expect(ann.getByAltText("Selected")).toBeVisible();
    await ann.getByLabel(/^Stego key/).fill(bobKey);
    await ann.getByRole("button", { name: "Reveal message" }).click();
    await expect(ann.getByText("Message found")).toBeVisible();
    await expect(ann.locator("pre")).toHaveText(secret);
  });

  await test.step("without the key, ann finds nothing", async () => {
    await ann.getByRole("button", { name: "New decode" }).click();
    await expect(ann.getByAltText("Selected")).toBeVisible();
    await ann.getByLabel(/^Stego key/).fill("");
    await ann.getByRole("button", { name: "Reveal message" }).click();
    await expect(ann.getByText("No message found")).toBeVisible();
    await expect(ann.locator("pre")).toHaveCount(0);
  });
});
