import { defineConfig, devices } from "@playwright/test";

const port = Number(process.env.BROWSER_TEST_PORT ?? 4517);
const baseURL = `http://localhost:${port}`;

export default defineConfig({
  testDir: "tests/browser",
  testMatch: "**/*.pw.ts",
  forbidOnly: !!process.env.CI,
  reporter: process.env.CI ? "list" : [["list"], ["html", { open: "never" }]],
  use: { baseURL },
  projects: [
    { name: "chromium", use: { ...devices["Desktop Chrome"] } },
    { name: "firefox", use: { ...devices["Desktop Firefox"] } },
  ],
  webServer: {
    command: `bun tests/browser/server.ts ${port}`,
    url: baseURL,
    reuseExistingServer: !process.env.CI,
  },
});
