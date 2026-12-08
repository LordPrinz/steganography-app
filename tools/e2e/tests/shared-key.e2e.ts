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

test("an image hidden with one user's account key is revealed by another user given the key and the receipt", async ({
  browser,
}, testInfo) => {
  const secret = `shared secret ${randomUUID()}`;
  const cover = { name: "cover.png", mimeType: "image/png", buffer: testPng(256, 256) };
  const stegoPath = testInfo.outputPath("keyed.png");
  // Two contexts: two separate sessions, as two people on two machines.
  const bob = await (await browser.newContext()).newPage();
  const ann = await (await browser.newContext()).newPage();
  let bobKey = "";
  let receipt = "";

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
    receipt = (await bob.locator("code", { hasText: /^rc_/ }).textContent())?.trim() ?? "";
    expect(receipt).toMatch(/^rc_/);
    const download = bob.waitForEvent("download");
    await bob.getByRole("link", { name: "Download PNG" }).click();
    await (await download).saveAs(stegoPath);
  });

  const decode = async (key: string, withReceipt: string) => {
    await ann.goto("/decode");
    await ann.locator('input[type="file"]').setInputFiles(stegoPath);
    await expect(ann.getByAltText("Selected")).toBeVisible();
    await ann.getByLabel(/^Stego key/).fill(key);
    await ann.getByLabel(/^Receipt/).fill(withReceipt);
    await ann.getByRole("button", { name: "Reveal message" }).click();
  };

  await test.step("ann, with no key of her own, reveals it with bob's key and receipt", async () => {
    await signUp(ann);
    await decode(bobKey, receipt);
    await expect(ann.getByText("Message found")).toBeVisible();
    await expect(ann.locator("pre")).toHaveText(secret);
  });

  await test.step("without the key, ann finds nothing", async () => {
    await decode("", "");
    await expect(ann.getByText("No message found")).toBeVisible();
    await expect(ann.locator("pre")).toHaveCount(0);
  });

  await test.step("once bob revokes, his key reveals nothing", async () => {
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
    await decode(bobKey, receipt);
    await expect(ann.getByText(/revoked by its owner/)).toBeVisible();
  });
});
