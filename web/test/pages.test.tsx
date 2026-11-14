import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { validateDraft } from "../src/components/RecipeEditor";
import { mock, path, renderApp } from "./util";

describe("routines", () => {
  it("lists routines; a paused schedule says it needs a phone", async () => {
    mock("first-run");
    renderApp("/routines");
    const row = await screen.findByRole("link", { name: "SMS myself" });
    expect(row).toHaveTextContent("Android");
    expect(row).toHaveTextContent("Version 1");
    expect(row).toHaveTextContent("Needs a phone");
  });

  it("detail: run on a phone (by phone), then the task appears in that phone's conversation", async () => {
    const { posts } = mock();
    const { user } = renderApp("/routines/rcp_01");
    await user.click(await screen.findByRole("button", { name: "Run on a phone" }));
    const sheet = await screen.findByRole("dialog", { name: "Run SMS myself" });
    // Only Android phones can run an Android routine: the iQOO is picked already.
    expect(within(sheet).getByRole("combobox", { name: "Phone" })).toHaveValue("ph_iqoo");
    await user.type(within(sheet).getByLabelText("text"), "Hello");
    await user.click(within(sheet).getByRole("button", { name: "Run" }));
    await waitFor(() => expect(posts("/api/recipes/rcp_01/run")[0]?.body).toEqual({ phoneId: "ph_iqoo", params: { text: "Hello" } }));
    await waitFor(() => expect(path()).toBe("/phones/ph_iqoo"));
    expect(await screen.findByText("Routine: SMS myself")).toBeInTheDocument();
  });

  it("a paused schedule asks for a phone", async () => {
    mock("first-run");
    renderApp("/routines/rcp_01");
    const card = await screen.findByLabelText("Schedule");
    expect(card).toHaveTextContent("Paused: needs a phone.");
    expect(within(card).getByRole("combobox", { name: "Phone for the schedule" })).toHaveValue("");
  });

  it("saving a schedule sends the phone", async () => {
    const { calls } = mock();
    const { user } = renderApp("/routines/rcp_01");
    const card = await screen.findByLabelText("Schedule");
    const cron = within(card).getByRole("textbox", { name: "When (cron, UTC)" });
    await user.clear(cron);
    await user.type(cron, "0 9 * * *");
    await user.selectOptions(within(card).getByRole("combobox", { name: "Phone for the schedule" }), "ph_iqoo");
    await user.click(within(card).getByRole("button", { name: "Save schedule" }));
    await waitFor(() => expect(calls.find((c) => c.method === "PUT" && c.path === "/api/recipes/rcp_01/schedule")?.body)
      .toEqual({ cron: "0 9 * * *", phoneId: "ph_iqoo", params: { text: "Good morning" } }));
    expect(await within(await screen.findByLabelText("Schedule")).findByText(/on iQOO/)).toBeInTheDocument();
  });

  it("the editor checks the routine as you type", async () => {
    expect(validateDraft("{").problems[0]!.path).toBe("(JSON)");
    const missing = validateDraft(JSON.stringify({ name: "x", platform: "android", params: {}, steps: [{ op: "type", text: "{{who}}" }] }));
    expect(missing.problems).toEqual([{ path: "steps.0.text", message: 'uses {{who}} but params has no "who"' }]);
    mock();
    const { user } = renderApp("/routines/new");
    const editor = await screen.findByRole("textbox", { name: "Routine" });
    await user.clear(editor);
    await user.click(editor);
    await user.paste("{");
    expect(await screen.findByRole("list", { name: "Problems" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Save routine" })).toBeDisabled();
  });
});

describe("history and a task's record", () => {
  it("lists every task with the phone it ran on, kept after the phone is gone", async () => {
    const { db } = mock();
    db.runs[0]!.phoneId = "ph_gone";
    db.runs[0]!.phoneName = "Old Pixel";
    renderApp("/history");
    const list = await screen.findByRole("list", { name: "History" });
    const battery = await within(list).findByRole("link", { name: "Check the battery" });
    expect(battery).toHaveTextContent("Old Pixel");
    expect(battery).toHaveTextContent("Done");
    expect(battery).toHaveTextContent("The battery is at 82% and charging.");
  });

  it("a task's record shows steps in plain words and screenshots with the taps", async () => {
    const { db } = mock();
    renderApp(`/tasks/${db.runs[0]!.id}`);
    const record = await screen.findByRole("list", { name: "Timeline" });
    expect(record).toHaveTextContent("Opened Settings");
    expect(record).toHaveTextContent("Tapped the screen");
    const marker = within(record).getByTestId("tap-marker");
    expect(marker).toHaveAttribute("data-y", "0.41");
    expect(screen.getByRole("status", { name: "Outcome" })).toHaveTextContent("The battery is at 82% and charging.");
    expect(screen.getByRole("link", { name: "Open iQOO" })).toHaveAttribute("href", "/phones/ph_iqoo");
  });
});

describe("settings", () => {
  it("theme writes data-theme on <html>; System removes it", async () => {
    mock();
    const { user } = renderApp("/settings");
    await user.click(await screen.findByRole("radio", { name: "Dark" }));
    expect(document.documentElement).toHaveAttribute("data-theme", "dark");
    await user.click(screen.getByRole("radio", { name: "Light" }));
    expect(document.documentElement).toHaveAttribute("data-theme", "light");
    await user.click(screen.getByRole("radio", { name: "System" }));
    expect(document.documentElement).not.toHaveAttribute("data-theme");
  });

  it("says the desktop app is coming, and whether the AI is running", async () => {
    mock();
    renderApp("/settings");
    expect(await screen.findByText("Desktop app coming soon.")).toBeInTheDocument();
    expect(await screen.findByText("Ready on Mac")).toBeInTheDocument();
  });
});
