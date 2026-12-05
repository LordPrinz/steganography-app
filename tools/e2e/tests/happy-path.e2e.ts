import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { PNG_SIGNATURE, testPng } from "./png.ts";

test("sign up, encode, download, decode, run the lab and find it all in the history", async ({
  page,
}, testInfo) => {
  const email = `e2e-${randomUUID()}@example.com`;
  const password = "correct horse battery staple";
  const secret = `e2e secret ${randomUUID()}`;
  const cover = { name: "cover.png", mimeType: "image/png", buffer: testPng(256, 256) };
  const message = page.getByLabel("Message");
  const picker = page.locator('input[type="file"]');

  // The browser reports every blocked inline script, style or image as a securitypolicyviolation event. The
  // binding outlives page loads, so violations of every page of the walk-through are collected.
  const violations: string[] = [];
  await page.exposeFunction("reportCspViolation", (text: string) => violations.push(text));
  await page.addInitScript(`
    document.addEventListener("securitypolicyviolation", (event) => {
      window.reportCspViolation(event.violatedDirective + " " + event.blockedURI + " " + event.sourceFile + ":" + event.lineNumber);
    });
  `);
  const consoleErrors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") consoleErrors.push(message.text());
  });

  await test.step("serve a strict CSP with a nonce", async () => {
    const response = await page.goto("/sign-up");
    const csp = response?.headers()["content-security-policy"] ?? "";
    const scriptSrc = csp.split("; ").find((part) => part.startsWith("script-src ")) ?? "";
    const styleSrc = csp.split("; ").find((part) => part.startsWith("style-src ")) ?? "";
    expect(scriptSrc).toMatch(/'nonce-[A-Za-z0-9+/=]+'/);
    expect(scriptSrc).not.toContain("'unsafe-inline'");
    // `next dev` loosens style-src for its overlay; CI serves the production build.
    if (process.env.CI) expect(styleSrc).not.toContain("'unsafe-inline'");
    // The nonce of the header is the one on the page's own scripts. The DOM hides the attribute, the HTML has it.
    const nonce = /'nonce-([^']+)'/.exec(scriptSrc)?.[1];
    expect(await response?.text()).toContain(`nonce="${nonce}"`);
  });

  await test.step("serve the policy on the 404 page too", async () => {
    const response = await page.goto(`/no-such-page-${randomUUID()}`);
    expect(response?.status()).toBe(404);
    expect(response?.headers()["content-security-policy"] ?? "").toMatch(/script-src [^;]*'nonce-/);
  });

  await test.step("sign up", async () => {
    await page.goto("/sign-up");
    await page.getByLabel("E-mail").fill(email);
    await page.getByLabel("Password", { exact: true }).fill(password);
    await page.getByRole("button", { name: "Create account" }).click();
    await expect(page).toHaveURL("/");
  });

  await test.step("upload a cover and encode with LSB", async () => {
    await page.goto("/encode");
    await picker.setInputFiles(cover);
    await expect(page.getByAltText("Selected")).toBeVisible();
    await message.fill(secret);
    await page.getByRole("button", { name: "Hide message" }).click();
    await expect(page).toHaveURL(/\/encode\?operation=/);
    await expect(page.getByText("Stego image", { exact: true })).toBeVisible();
  });

  const stegoPath = testInfo.outputPath("stego.png");
  await test.step("download the stego image byte for byte", async () => {
    // The checksum note appears once the bytes are fetched and match the stored image.
    await expect(page.getByText("SHA-256 matches the stored image")).toBeVisible();
    const download = page.waitForEvent("download");
    await page.getByRole("link", { name: "Download PNG" }).click();
    await (await download).saveAs(stegoPath);
    expect((await readFile(stegoPath)).subarray(0, 8).equals(PNG_SIGNATURE)).toBe(true);
  });

  await test.step("decode the downloaded file with the chosen method", async () => {
    await page.goto("/decode");
    await picker.setInputFiles(stegoPath);
    await expect(page.getByAltText("Selected")).toBeVisible();
    await page.getByText("Choose methods", { exact: true }).click();
    await page.getByRole("checkbox", { name: /LSB/ }).check();
    await page.getByRole("button", { name: "Reveal message" }).click();
    await expect(page.getByText("Message found")).toBeVisible();
    await expect(page.locator("pre")).toHaveText(secret);
  });

  await test.step("decode the same image with auto detection", async () => {
    // "New decode" returns to the form with the same image already chosen; the mode defaults to auto.
    await page.getByRole("button", { name: "New decode" }).click();
    await expect(page.getByAltText("Selected")).toBeVisible();
    await page.getByRole("button", { name: "Reveal message" }).click();
    await expect(page.getByText("Auto (every method)")).toBeVisible();
    await expect(page.getByText("Message found")).toBeVisible();
    await expect(page.locator("pre")).toHaveText(secret);
  });

  await test.step("run lab mode A", async () => {
    await page.goto("/lab");
    await picker.setInputFiles(cover);
    await expect(page.getByAltText("Selected")).toBeVisible();
    await expect(page.getByRole("radio", { name: /Compare methods/ })).toBeChecked();
    await message.fill("lab message");
    await page.getByRole("button", { name: "Run experiment" }).click();
    await expect(page).toHaveURL(/\/lab\?experiment=/);
    await expect(page.getByText("Survival by attack strength", { exact: true })).toBeVisible({
      timeout: 120_000,
    });
  });

  await test.step("find all four runs in the history", async () => {
    await page.getByRole("link", { name: "History" }).first().click();
    await expect(page).toHaveURL("/history");
    const rows = page
      .getByRole("listitem")
      .filter({ has: page.getByRole("link", { name: /Details/ }) });
    await expect(rows).toHaveCount(4);
    const ofType = (label: string) => rows.filter({ has: page.getByText(label, { exact: true }) });
    await expect(ofType("Encode")).toHaveCount(1);
    const decodes = ofType("Decode");
    await expect(decodes).toHaveCount(2);
    await expect(decodes.filter({ has: page.getByText("LSB", { exact: true }) })).toHaveCount(1);
    await expect(decodes.filter({ has: page.getByText("Auto", { exact: true }) })).toHaveCount(1);
    await expect(ofType("Experiment")).toHaveCount(1);
    for (const row of await rows.all()) await expect(row).toContainText("Succeeded");
  });

  await test.step("open the menus, the theme toggle and the mobile sheet", async () => {
    await page.goto("/");
    await page.getByRole("button", { name: "Account menu" }).click();
    await expect(page.getByRole("menu")).toBeVisible();
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "Change theme" }).click();
    await page.getByRole("menuitemradio", { name: "Dark" }).click();
    await expect(page.locator("html")).toHaveClass(/dark/);
    await page.setViewportSize({ width: 390, height: 800 });
    await page.getByRole("button", { name: "Open menu" }).click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toBeHidden();
  });

  await test.step("the whole walk-through broke no CSP rule", async () => {
    expect(violations).toEqual([]);
    expect(
      consoleErrors.filter((text) => /content security policy|refused to/i.test(text)),
    ).toEqual([]);
  });
});
