import { expect, test } from "@playwright/test";

// The whole story against the dev server's simulator (autoplay): first run → Add phone → the phone scans and sets up →
// Attach Clicker → a task streams → a second phone → Use it here.
test("onboarding to a first task, then a second phone and Use it here", async ({ page }, info) => {
  test.skip(info.project.name === "phone", "the wide-window story; the phone project checks the compact layout");
  // The simulator plays the whole story on timers (about 30 s), so this one test gets more than the 30 s default.
  test.setTimeout(60_000);
  await page.goto("/?sim=first-run");
  await page.getByRole("main").getByRole("button", { name: "Add phone" }).click();
  const sheet = page.getByRole("dialog", { name: "Add phone" });
  await expect(sheet.getByRole("img", { name: "Code for the phone's camera" })).toBeVisible();
  await expect(sheet.getByRole("listitem", { name: "Linked to Phonepilot: done" })).toBeVisible({ timeout: 10_000 });
  // Linked: the sheet goes straight on to the Clicker.
  await sheet.getByRole("button", { name: "Attach Phonepilot Keyboard" }).click({ timeout: 10_000 });
  await expect(sheet).toBeHidden();
  await page.getByRole("dialog", { name: "Attach Phonepilot Keyboard" }).getByRole("button", { name: /Phonepilot Keyboard F429/ }).click();
  await expect(page.getByText("Phonepilot Keyboard F429 attached")).toBeVisible({ timeout: 10_000 });

  await page.getByRole("textbox", { name: "Tell the AI what to do on iQOO" }).fill("Check the battery");
  await page.getByRole("button", { name: "Send" }).click();
  await expect(page.getByRole("button", { name: "Stop" })).toBeVisible();
  await expect(page.getByRole("status", { name: "Answer" })).toContainText("82%", { timeout: 15_000 });

  // A second phone: the simulator scans it as an iPhone; attach the same Clicker, then hand it back to the iQOO.
  await page.getByRole("complementary", { name: "Phones" }).getByRole("button", { name: "Add phone" }).click();
  await page.getByRole("dialog", { name: "Add phone" }).getByRole("button", { name: "Attach Phonepilot Keyboard" }).click({ timeout: 15_000 });
  await page.getByRole("dialog", { name: "Attach Phonepilot Keyboard" }).getByRole("button", { name: /Phonepilot Keyboard F429/ }).click();
  await expect(page.getByRole("link", { name: /^iQOO, .*Phonepilot Keyboard on iPhone/ })).toBeVisible({ timeout: 10_000 });
  await page.getByRole("link", { name: /^iQOO/ }).click();
  await page.getByRole("region", { name: "Composer" }).getByRole("button", { name: "Use it here" }).click();
  await expect(page.getByRole("link", { name: /^iPhone, .*Phonepilot Keyboard on iQOO/ })).toBeVisible();
});

test("phone width: the list, a conversation, back", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/?sim=two-phones");
  await page.getByRole("link", { name: /^iPhone/ }).click();
  await expect(page.getByRole("heading", { level: 1, name: "iPhone" })).toBeVisible();
  await expect(page.getByRole("region", { name: "Composer" })).toContainText("Phonepilot Keyboard on iQOO");
  await page.getByRole("button", { name: "All phones" }).click();
  await expect(page.getByRole("navigation", { name: "Your phones" })).toBeVisible();
});

test("a brand-new Clicker set up over USB (the simulated one), finished on the phone", async ({ page }, info) => {
  test.skip(info.project.name !== "phone", "one run is enough: at phone width, where the sheet is a bottom sheet");
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/?sim=first-run");
  // The simulator's own button sits over the sheet's footer at this width; it isn't part of the app.
  await page.addStyleTag({ content: "#sim-root { display: none !important; }" });
  await page.getByRole("main").getByRole("button", { name: "Add phone" }).click();
  await page.getByRole("dialog", { name: "Add phone" }).getByRole("button", { name: "Attach Phonepilot Keyboard" }).click({ timeout: 15_000 });
  const sheet = page.getByRole("dialog", { name: "Attach Phonepilot Keyboard" });
  await sheet.getByRole("button", { name: "Set up over USB" }).click();
  const wifi = sheet.getByRole("form", { name: "Wi-Fi for the Phonepilot Keyboard" });
  await wifi.getByLabel("Wi-Fi password").fill("password1");
  await wifi.getByRole("button", { name: "Join" }).click();
  await expect(sheet.getByText("Finish on the phone: tap Pair.").first()).toBeVisible({ timeout: 15_000 });
  await expect(sheet.getByText("Ready. The AI can tap and type on this phone.")).toBeVisible({ timeout: 15_000 });
  const box = await sheet.boundingBox();
  expect(box!.width).toBeLessThanOrEqual(390);
  await sheet.getByRole("button", { name: "Done" }).click();
  await expect(sheet).toBeHidden();
});

test("remote control: take control of a sleeping phone, it wakes by itself, a click and Home reach it", async ({ page }, info) => {
  test.skip(info.project.name === "phone", "one run is enough: the wide window, where the large view has its buttons beside the screen");
  await page.goto("/phones/ph_iqoo?sim=two-phones");
  await page.getByRole("button", { name: "Simulator ▸" }).click();
  await page.getByRole("button", { name: "iQOO: screen goes dark" }).click();
  await page.getByRole("complementary", { name: "Simulator" }).getByRole("button", { name: "Hide", exact: true }).click();
  await expect(page.getByRole("application", { name: "iQOO's screen" }).getByText("iQOO is asleep.")).toBeVisible();

  await page.getByRole("complementary", { name: "Phone panel" }).getByRole("button", { name: "Take control" }).click();
  const view = page.getByRole("region", { name: "iQOO's screen, large" });
  const screenEl = view.getByRole("application", { name: "iQOO's screen" });
  // Opening the large view wakes it once by itself, step by step.
  await expect(screenEl.getByText("Waking iQOO…")).toBeVisible();
  await expect(screenEl.locator(".remote-overlay")).toHaveCount(0, { timeout: 10_000 });
  await expect(screenEl.locator("img.remote-img")).toBeVisible();

  // A click on the Settings icon is a tap there; Home is a phone button.
  const box = (await screenEl.locator("img.remote-img").boundingBox())!;
  const tap = page.waitForRequest((r) => r.url().endsWith("/api/phones/ph_iqoo/command") && r.postDataJSON().cmd.op === "tap");
  await page.mouse.click(box.x + box.width * 0.17, box.y + box.height * 0.4);
  expect((await tap).postDataJSON().cmd).toMatchObject({ op: "tap" });
  await expect(screenEl.getByTestId("live-mark").first()).toHaveAttribute("data-who", "you");
  const home = page.waitForRequest((r) => r.url().endsWith("/api/phones/ph_iqoo/command") && r.postDataJSON().cmd.op === "consumer");
  await view.getByRole("button", { name: "Home" }).click();
  expect((await home).postDataJSON().cmd).toEqual({ op: "consumer", usage: "HOME" });

  // Typing goes to the phone while the screen has the keyboard; Esc gives it back.
  await screenEl.focus();
  await expect(view.getByText("Typing goes to iQOO. Esc gives your keyboard back.")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(screenEl).not.toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page).toHaveURL(/\/phones\/ph_iqoo$/);
});
