import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineConfig } from "../../../../desktop/node_modules/@playwright/test/index.mjs";

export default defineConfig({
  workers: 1,
  reporter: "list",
  outputDir: join(tmpdir(), "tn-w2-terminal", "results"),
  timeout: 120_000,
  expect: { timeout: 15_000 },
});
