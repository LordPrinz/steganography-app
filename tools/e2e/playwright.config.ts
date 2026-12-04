import { randomInt } from "node:crypto";
import { defineConfig } from "@playwright/test";

const WEB_URL = "http://localhost:3000";
const API_HEALTH_URL = "http://localhost:4000/api/v1/health";
const ROOT = new URL("../..", import.meta.url).pathname;
const SERVER_TIMEOUT_MS = 120_000;

/**
 * A fresh address per run. The API limits sign-ups per client IP (5 an hour) and, through the Next
 * server it trusts, takes that address from `X-Client-IP`, so reruns on one machine would hit the limit.
 */
const clientIp = `10.${randomInt(256)}.${randomInt(256)}.${randomInt(1, 255)}`;

export default defineConfig({
  testDir: "tests",
  // Not `*.spec.ts`: `bun test` would pick those up.
  testMatch: "**/*.e2e.ts",
  // One test walks the whole system in order; there is nothing to parallelise.
  fullyParallel: false,
  workers: 1,
  timeout: 180_000,
  expect: { timeout: 15_000 },
  forbidOnly: Boolean(process.env.CI),
  retries: 0,
  reporter: process.env.CI ? [["github"], ["html", { open: "never" }]] : "list",
  use: {
    baseURL: WEB_URL,
    extraHTTPHeaders: { "X-Client-IP": clientIp },
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  projects: [{ name: "chromium", use: { browserName: "chromium" } }],
  // The API and the worker read ../../.env. Locally, servers already running are reused.
  webServer: [
    {
      command: "bun run --filter '@stego/api' --filter '@stego/worker' start",
      cwd: ROOT,
      url: API_HEALTH_URL,
      stdout: "pipe",
      stderr: "pipe",
      reuseExistingServer: !process.env.CI,
      timeout: SERVER_TIMEOUT_MS,
    },
    {
      // CI builds the web app in an earlier step and serves it; locally `dev` needs no build.
      command: `bun run --filter '@stego/web' ${process.env.CI ? "start" : "dev"}`,
      cwd: ROOT,
      url: WEB_URL,
      stdout: "pipe",
      stderr: "pipe",
      reuseExistingServer: !process.env.CI,
      timeout: SERVER_TIMEOUT_MS,
    },
  ],
});
