import { expect, test } from "@playwright/test";

// The journey a first-time visitor takes, end to end against the real API, real ingestion
// and real retrieval. Runs without an Anthropic key (extractive mode), so CI needs no secrets.
test("sample workspace: ask with citations, run a brief, delete the account", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Answers you can check." })).toBeVisible();
  await page.getByRole("button", { name: "Try the sample workspace" }).first().click();
  await expect(page).toHaveURL(/\/app\/ask$/);

  // Sample documents go through the real pipeline; the composer unlocks once they're indexed.
  await expect(page.locator("#question")).toBeEnabled({ timeout: 120_000 });
  await page.getByRole("button", { name: /breach notification window/ }).click();

  await expect(page.getByRole("button", { name: "Copy answer" })).toBeVisible({ timeout: 60_000 });
  await expect(page).toHaveURL(/\/app\/ask\/[0-9a-f-]{36}$/);
  await page.getByRole("button", { name: "Show source 1" }).first().click();
  const sources = page.getByRole("complementary", { name: "Sources" });
  await expect(sources).toBeVisible();
  await expect(sources.getByText("Cloudline Master Services Agreement").first()).toBeVisible();

  await sources.getByRole("link", { name: "View in document" }).click();
  await expect(page).toHaveURL(/\/app\/library\/.+\?chunk=/);
  await expect(page.locator(".highlight")).toBeVisible();

  // Brief: the plan waits for human approval before any research runs.
  await page.getByRole("link", { name: "Briefs" }).click();
  await page.getByLabel("What should the brief cover?").fill("Compare liability caps and termination rights across the vendor agreements.");
  await page.getByRole("button", { name: /Create brief|Draft a plan/ }).click();
  await expect(page.getByRole("heading", { name: /research plan/ })).toBeVisible({ timeout: 30_000 });
  // Without AI the plan starts with one blank question to fill in; with AI the drafted plan is kept.
  if (!(await page.getByLabel("Research question 1").inputValue())) {
    await page.getByLabel("Research question 1").fill("What is the liability cap in each agreement?");
  }
  await page.getByRole("button", { name: "Approve and start research" }).click();
  await expect(page.getByRole("heading", { name: "Findings by question" })).toBeVisible({ timeout: 60_000 });
  await expect(page.getByRole("link", { name: "Export Markdown" })).toBeVisible();

  // Deleting the workspace signs out and returns home.
  await page.getByRole("link", { name: "Settings" }).click();
  await page.getByRole("button", { name: "Delete account" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Delete account" }).click();
  await expect(page).toHaveURL(/\/$/);
  await page.goto("/app/ask");
  await expect(page).toHaveURL(/\/login/);
});
