import { defineConfig } from "@playwright/test";

export default defineConfig({
  workers: 1,
  reporter: "list",
  outputDir: "../../node_modules/.cache/e2e",
  timeout: 120_000,
  expect: { timeout: 15_000 },
});
