import { expect, test } from "@playwright/test";

// The whole story against the dev server's simulator (autoplay): first run → Add phone → the phone scans and sets up →
// Attach Clicker → a task streams → a second phone → Use it here.
test("onboarding to a first task, then a second phone and Use it here", async ({ page }, info) => {
  test.skip(info.project.name === "phone", "the wide-window story; the phone project checks the compact layout");
  await page.goto("/?sim=first-run");
  await page.getByRole("main").getByRole("button", { name: "Add phone" }).click();
  const sheet = page.getByRole("dialog", { name: "Add phone" });
  await expect(sheet.getByRole("img", { name: "Code for the phone's camera" })).toBeVisible();
  await expect(sheet.getByRole("listitem", { name: "Linked to esp-auto: done" })).toBeVisible({ timeout: 10_000 });
  await expect(sheet).toBeHidden({ timeout: 10_000 });

  const composer = page.getByRole("region", { name: "Composer" });
  await expect(composer).toContainText("Attach a Clicker so the AI can tap");
  await composer.getByRole("button", { name: "Attach Clicker" }).click();
  await page.getByRole("dialog", { name: "Attach Clicker" }).getByRole("button", { name: /Clicker F429/ }).click();
  await expect(page.getByText("Clicker F429 attached")).toBeVisible({ timeout: 10_000 });

  await page.getByRole("textbox", { name: "Tell the AI what to do on iQOO" }).fill("Check the battery");
  await page.getByRole("button", { name: "Send" }).click();
  await expect(page.getByRole("button", { name: "Stop" })).toBeVisible();
  await expect(page.getByRole("status", { name: "Answer" })).toContainText("82%", { timeout: 15_000 });

  // A second phone: the simulator scans it as an iPhone; attach the same Clicker, then hand it back to the iQOO.
  await page.getByRole("complementary", { name: "Phones" }).getByRole("button", { name: "Add phone" }).click();
  await expect(page.getByRole("dialog", { name: "Add phone" })).toBeHidden({ timeout: 15_000 });
  await page.getByRole("region", { name: "Composer" }).getByRole("button", { name: "Attach Clicker" }).click();
  await page.getByRole("dialog", { name: "Attach Clicker" }).getByRole("button", { name: /Clicker F429/ }).click();
  await expect(page.getByRole("link", { name: /^iQOO, .*Clicker on iPhone/ })).toBeVisible({ timeout: 10_000 });
  await page.getByRole("link", { name: /^iQOO/ }).click();
  await page.getByRole("region", { name: "Composer" }).getByRole("button", { name: "Use it here" }).click();
  await expect(page.getByRole("link", { name: /^iPhone, .*Clicker on iQOO/ })).toBeVisible();
});

test("phone width: the list, a conversation, back", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/?sim=two-phones");
  await page.getByRole("link", { name: /^iPhone/ }).click();
  await expect(page.getByRole("heading", { level: 1, name: "iPhone" })).toBeVisible();
  await expect(page.getByRole("region", { name: "Composer" })).toContainText("Clicker on iQOO");
  await page.getByRole("button", { name: "All phones" }).click();
  await expect(page.getByRole("navigation", { name: "Your phones" })).toBeVisible();
});
