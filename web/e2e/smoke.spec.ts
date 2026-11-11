import { expect, test } from "@playwright/test";

test("stop and resume a rig, start a run, approve its tap", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("article", { name: "iQOO 11" }).click();
  await expect(page.getByRole("heading", { name: "iQOO 11" })).toBeVisible();

  // Kill switch: lift the cover, then press.
  await page.getByRole("button", { name: "Lift cover to stop" }).click();
  await page.getByRole("button", { name: "Stop rig" }).click();
  await expect(page.getByRole("status", { name: "Rig state" })).toHaveText("Paused");
  await page.getByRole("button", { name: "Resume" }).click();
  await expect(page.getByRole("status", { name: "Rig state" })).toHaveText("Ready");

  await page.getByLabel("What should the phone do?").fill("Turn on Do Not Disturb");
  await page.getByRole("button", { name: "Start run" }).click();
  await expect(page.getByRole("heading", { name: "Turn on Do Not Disturb" })).toBeVisible();
  // The mock plays a short scripted run over the rig socket, ending in an approval request.
  await expect(page.getByRole("list", { name: "Timeline" }).locator('[data-kind="frame"]').first()).toBeVisible();
  await page.getByRole("link", { name: "Review" }).click();

  const card = page.getByRole("article", { name: "Tap 'Confirm' in Settings" });
  await expect(card).toBeVisible();
  const approve = card.getByRole("button", { name: "Approve" });
  await expect(approve).toBeEnabled();
  await approve.click();
  await expect(page.getByRole("region", { name: "Decided" }).getByRole("article", { name: "Tap 'Confirm' in Settings" })
    .getByRole("status")).toHaveText("Approved");
});
