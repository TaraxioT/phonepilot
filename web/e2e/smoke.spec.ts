import { expect, test } from "@playwright/test";

test("task first: send a task and watch it run straight through to the answer", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByLabel("What should your phone do?")).toBeVisible();
  const task = page.getByRole("region", { name: "Task" });

  // The phone is busy with a task: stop it from the dock so it can take a new one.
  await expect(page.getByRole("button", { name: "Send" })).toBeDisabled();
  await page.getByRole("button", { name: "Lift cover to stop" }).click();
  await page.getByRole("button", { name: "Stop rig" }).click();
  await page.getByRole("button", { name: "Resume" }).click();

  // A suggestion fills the box; Send starts the task and the live view follows it. Nothing waits for approval.
  await page.getByRole("list", { name: "Suggestions" }).getByRole("button", { name: "Turn on Do Not Disturb" }).click();
  await page.getByRole("button", { name: "Send" }).click();
  await expect(task.getByRole("heading", { name: "Turn on Do Not Disturb" })).toBeVisible();
  await expect(task.getByRole("img", { name: "Latest screenshot of the phone" })).toBeVisible();
  await expect(task.getByRole("list", { name: "Steps" })).toContainText("Looking at the home screen.");
  await expect(task.getByRole("status", { name: "Answer" })).toContainText("confirmed in Settings", { timeout: 10_000 });
  await expect(page.getByRole("button", { name: "Approve" })).toHaveCount(0);

  // History has it, one click away.
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "History" }).click();
  await expect(page.getByRole("list", { name: "History" }).getByRole("article", { name: "Turn on Do Not Disturb" })).toBeVisible();
});

test("kill switch on the phone page: stop and resume", async ({ page }) => {
  await page.goto("/rigs");
  await page.getByRole("article", { name: "iQOO 11" }).click();
  await expect(page.getByRole("heading", { name: "iQOO 11" })).toBeVisible();
  await page.getByRole("button", { name: "Lift cover to stop" }).click();
  await page.getByRole("button", { name: "Stop rig" }).click();
  await expect(page.getByRole("status", { name: "Rig state" })).toHaveText("Paused");
  await page.getByRole("button", { name: "Resume" }).click();
  await expect(page.getByRole("status", { name: "Rig state" })).toHaveText("Ready");
});
