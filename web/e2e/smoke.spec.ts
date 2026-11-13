import { expect, test } from "@playwright/test";

test("task first: approve inline, then send a task and watch it finish", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByLabel("What should your phone do?")).toBeVisible();
  const task = page.getByRole("region", { name: "Task" });

  // The phone is busy with a task that waits on an approval: answer it right here.
  const card = task.getByRole("article", { name: "Tap 'Send' in Messages" });
  await expect(card).toBeVisible();
  await expect(card.getByRole("button", { name: "Approve" })).toBeEnabled();
  await card.getByRole("button", { name: "Approve" }).click();
  await expect(task.getByRole("status", { name: "Answer" })).toBeVisible();

  // A suggestion fills the box; Send starts the task and the live view follows it.
  await page.getByRole("list", { name: "Suggestions" }).getByRole("button", { name: "Turn on Do Not Disturb" }).click();
  await page.getByRole("button", { name: "Send" }).click();
  await expect(task.getByRole("heading", { name: "Turn on Do Not Disturb" })).toBeVisible();
  await expect(task.getByRole("img", { name: "Latest screenshot of the phone" })).toBeVisible();
  await expect(task.getByRole("list", { name: "Steps" })).toContainText("Looking at the home screen.");

  // The scripted run stops for an approval before changing a setting.
  const confirm = task.getByRole("article", { name: "Tap 'Confirm' in Settings" });
  await expect(confirm.getByRole("button", { name: "Approve" })).toBeEnabled({ timeout: 10_000 });
  await confirm.getByRole("button", { name: "Approve" }).click();
  await expect(task.getByRole("status", { name: "Answer" })).toContainText("confirmed in Settings");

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
