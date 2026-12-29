import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "tests/e2e",
  timeout: 45_000,
  // The tests check results, not speed, and CI machines are sometimes several times slower.
  expect: { timeout: 20_000 },
  workers: 4,
  fullyParallel: true,
});
