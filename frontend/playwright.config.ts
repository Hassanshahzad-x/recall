import { defineConfig } from "@playwright/test";

// Runs against a live stack: the API on :8000 (with Postgres) and the web app.
// Locally, start both yourself and set E2E_BASE_URL if Vite isn't on :5173; in CI the
// webServer entries below start them.
const baseURL = process.env.E2E_BASE_URL ?? "http://localhost:5173";

export default defineConfig({
  testDir: "e2e",
  timeout: 180_000,
  expect: { timeout: 15_000 },
  use: { baseURL, channel: process.env.PW_CHANNEL, trace: "retain-on-failure" },
  webServer: process.env.CI
    ? [
        { command: "cd ../backend && uv run uvicorn app.main:app --port 8000", url: "http://localhost:8000/api/health", timeout: 180_000 },
        { command: "npx vite --port 5173 --strictPort", url: baseURL, timeout: 60_000 },
      ]
    : undefined,
});
