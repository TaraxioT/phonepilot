// The live screen you use, against the simulator: clicks and keys become commands, the phone's buttons, waking and
// unlocking, the large view's automatic wake, the AI's marks, the unlock code and Teach.
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createMockDb } from "../src/mocks/db";
import { mock, path, renderApp } from "./util";

/** The picture sits at (0,0) and is 450×1000 on the page (the simulated Android's frame, no letterboxing). */
beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    const r = this.classList.contains("remote-img") ? { left: 0, top: 0, width: 450, height: 1000 } : { left: 0, top: 0, width: 0, height: 0 };
    return { ...r, x: r.left, y: r.top, right: r.left + r.width, bottom: r.top + r.height, toJSON: () => r } as DOMRect;
  });
});
afterEach(() => vi.restoreAllMocks());

const panel = () => screen.findByRole("complementary", { name: "Phone panel" });
/** The live screen, once a picture is on it. */
async function liveScreen(name = "iQOO") {
  const el = await screen.findByRole("application", { name: `${name}'s screen` });
  await waitFor(() => expect(el.querySelector("img.remote-img")).toBeTruthy());
  return el;
}
const click = (el: HTMLElement, x: number, y: number) => {
  fireEvent.pointerDown(el, { clientX: x, clientY: y, pointerId: 1, pointerType: "mouse", button: 0 });
  fireEvent.pointerUp(el, { clientX: x, clientY: y, pointerId: 1, pointerType: "mouse", button: 0 });
};
const commands = (calls: Array<{ method: string; path: string; body: unknown }>, phone = "ph_iqoo") =>
  calls.filter((c) => c.method === "POST" && c.path === `/api/phones/${phone}/command`).map((c) => (c.body as { cmd: unknown }).cmd);

describe("the live screen you use", () => {
  it("shows live frames and turns a click into a tap at the point, drawn at once in your colour", async () => {
    const { calls, db } = mock();
    renderApp("/phones/ph_iqoo");
    await panel();
    const el = await liveScreen();
    expect(el.querySelector("img")!.getAttribute("src")).toMatch(/^blob:live\//);
    // Settings is the fifth icon on the simulated home screen.
    click(el, 78, 400);
    const mark = within(el).getByTestId("live-mark");
    expect(mark).toHaveAttribute("data-who", "you");
    await waitFor(() => expect(commands(calls)).toEqual([{ op: "tap", x: 0.1733, y: 0.4, holdMs: 60 }]));
    await waitFor(() => expect(db.phones[0]!.scene).toBe("settings"));
    // A drag is a swipe.
    fireEvent.pointerDown(el, { clientX: 225, clientY: 800, pointerId: 2, pointerType: "touch" });
    fireEvent.pointerMove(el, { clientX: 225, clientY: 500, pointerId: 2, pointerType: "touch" });
    expect(within(el).getByTestId("live-drag")).toBeInTheDocument();
    fireEvent.pointerUp(el, { clientX: 225, clientY: 300, pointerId: 2, pointerType: "touch" });
    await waitFor(() => expect(commands(calls).at(-1)).toMatchObject({ op: "swipe", x1: 0.5, y1: 0.8, x2: 0.5, y2: 0.3 }));
  });

  it("types: characters batch into one type, Enter after them; Esc gives the keyboard back; other characters are refused once", async () => {
    const { calls } = mock();
    const { user } = renderApp("/phones/ph_iqoo");
    const el = await liveScreen();
    el.focus();
    expect(await screen.findByText("Typing goes to iQOO. Esc gives your keyboard back.")).toBeInTheDocument();
    await user.keyboard("hi{Enter}");
    await waitFor(() => expect(commands(calls)).toEqual([{ op: "type", text: "hi", charDelayMs: 25 }, { op: "key", key: "ENTER", mods: [] }]));
    fireEvent.keyDown(el, { key: "é" });
    expect(await screen.findByText("The Phonepilot Keyboard types plain letters, numbers and symbols.")).toBeInTheDocument();
    fireEvent.keyDown(el, { key: "Escape" });
    expect(el).not.toHaveFocus();
    expect(commands(calls)).toHaveLength(2);
    // Paste types what it can, in one go.
    el.focus();
    fireEvent.paste(el, { clipboardData: { getData: () => "On my way" } });
    await waitFor(() => expect(commands(calls).at(-1)).toEqual({ op: "type", text: "On my way", charDelayMs: 25 }));
  });

  it("the phone's buttons: Home, Back, Recent apps, volume, Wake, Lock (and Unlock once a code is saved)", async () => {
    const { calls } = mock();
    const { user } = renderApp("/phones/ph_iqoo");
    await liveScreen();
    const buttons = screen.getByRole("group", { name: "iQOO's buttons" });
    expect(within(buttons).getAllByRole("button").map((b) => b.getAttribute("aria-label")))
      .toEqual(["Back", "Home", "Recent apps", "Volume down", "Volume up", "Wake", "Lock"]);
    await user.click(within(buttons).getByRole("button", { name: "Home" }));
    await user.click(within(buttons).getByRole("button", { name: "Recent apps" }));
    await waitFor(() => expect(commands(calls)).toEqual([{ op: "consumer", usage: "HOME" }, { op: "key", key: "TAB", mods: ["GUI"] }]));
  });

  it("an iPhone gets Search, no Back", async () => {
    const db = createMockDb("two-phones");
    db.clickers[0]!.activePhoneId = "ph_iphone";
    db.phones[1]!.scene = "home";
    mock(db);
    renderApp("/phones/ph_iphone");
    await liveScreen("iPhone");
    const labels = within(screen.getByRole("group", { name: "iPhone's buttons" })).getAllByRole("button").map((b) => b.getAttribute("aria-label"));
    expect(labels).toContain("Search");
    expect(labels).not.toContain("Back");
  });

  it("a command the Clicker couldn't do says why in plain words", async () => {
    const db = createMockDb("two-phones");
    db.phones[0]!.attachState = "attached";
    mock(db);
    renderApp("/phones/ph_iqoo");
    const el = await liveScreen();
    db.phones[0]!.online = true;
    // The Clicker loses the phone over Bluetooth: the ack comes back ok:false.
    db.clickers[0]!.activePhoneId = "ph_iqoo";
    db.phones[0]!.attachState = "pending";
    click(el, 200, 500);
    expect(await screen.findByText("The Phonepilot Keyboard isn't connected to iQOO over Bluetooth. Keep it close to the phone and try again.")).toBeInTheDocument();
  });

  it("during a task you can still use it, the AI is told; its actions draw as they happen, yours from another window too", async () => {
    const { db, sim, calls } = mock("working");
    renderApp("/phones/ph_iqoo");
    const el = await liveScreen();
    expect(screen.getByText("The AI is told what you do.")).toBeInTheDocument();
    const runId = db.runs.find((r) => r.status === "running")!.id;
    act(() => sim.emit(runId, { type: "command", cmd: { op: "tap", x: 0.78, y: 0.25, holdMs: 60 }, ack: { t: "ack", id: "a1", ok: true, durMs: 60 } }));
    const ai = await within(el).findByTestId("live-mark");
    expect(ai).toHaveAttribute("data-who", "ai");
    expect(ai).toHaveTextContent("AI");
    expect(ai).toHaveAttribute("data-x", "0.78");
    act(() => sim.emit(runId, { type: "command", cmd: { op: "type", text: "a long message", charDelayMs: 25 }, ack: { t: "ack", id: "a2", ok: true, durMs: 60 } }));
    expect(await within(el).findByText("Typing “a long…”")).toBeInTheDocument();
    act(() => sim.someoneTaps("ph_iqoo"));
    await waitFor(() => expect(within(el).getAllByTestId("live-mark").filter((m) => m.dataset.who === "you")).toHaveLength(1));

    // Your own tap is recorded in the task (user_action) and isn't drawn twice when it comes back.
    click(el, 100, 100);
    await waitFor(() => expect(commands(calls)).toHaveLength(1));
    await waitFor(() => expect(db.events.get(runId)!.filter((e) => e.event.type === "user_action")).toHaveLength(2));
    await new Promise((r) => setTimeout(r, 30));
    expect(within(el).getAllByTestId("live-mark").filter((m) => m.dataset.who === "you" && m.dataset.x === "0.2222")).toHaveLength(1);

    // The conversation shows the hand-over.
    const steps = await screen.findByRole("list", { name: "Steps" });
    await waitFor(() => expect(within(steps).getAllByText("You tapped")).toHaveLength(2));
  });
});

describe("asleep, locked, offline, waking", () => {
  it("asleep: Wake walks the bring-up in plain words, then the screen is usable", async () => {
    const db = createMockDb("two-phones");
    db.phones[0]!.power = "off";
    db.bringUpStepMs = 40;
    const m = mock(db);
    db.bringUpStepMs = 40;
    const { user } = renderApp("/phones/ph_iqoo");
    const el = await liveScreen();
    expect(within(el).getByText("iQOO is asleep.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /^iQOO, Ready/ })).toHaveTextContent("Asleep");
    await user.click(within(el).getByRole("button", { name: "Wake" }));
    expect(await within(el).findByText("Waking iQOO…")).toBeInTheDocument();
    await waitFor(() => expect(m.posts("/api/phones/ph_iqoo/wake")).toEqual([{ method: "POST", path: "/api/phones/ph_iqoo/wake", body: { unlock: true } }]));
    await waitFor(() => expect(within(el).queryByText("iQOO is asleep.")).not.toBeInTheDocument());
    await waitFor(() => expect(el.querySelector(".remote-overlay")).toBeNull());
  });

  it("locked with a saved code: Unlock; without one: says a code can be saved and links to it", async () => {
    const db = createMockDb("two-phones");
    db.phones[0]!.power = "locked";
    const m = mock(db);
    const { user } = renderApp("/phones/ph_iqoo");
    const el = await liveScreen();
    expect(within(el).getByText("iQOO is locked.")).toBeInTheDocument();
    expect(within(el).getByText(/Save its unlock code and the Phonepilot Keyboard can unlock it from here\./)).toBeInTheDocument();
    await user.click(within(el).getByRole("link", { name: "Unlock code" }));
    expect(screen.getByLabelText("Unlock code")).toHaveFocus();

    db.phones[0]!.passcode = "2468";
    m.hubs.pushStatus("clk_f429");
    await user.click(await within(el).findByRole("button", { name: "Unlock" }));
    await waitFor(() => expect(m.posts("/api/phones/ph_iqoo/unlock")).toHaveLength(1));
    await waitFor(() => expect(within(el).queryByText("iQOO is locked.")).not.toBeInTheDocument());
  });

  it("a wake that fails shows the sentence it came with", async () => {
    const db = createMockDb("two-phones");
    db.phones[0]!.online = false;
    db.phones[0]!.unreachable = true;
    mock(db);
    const { user } = renderApp("/phones/ph_iqoo");
    const el = await screen.findByRole("application", { name: "iQOO's screen" });
    expect(within(el).getByText("iQOO isn't connected.")).toBeInTheDocument();
    await user.click(within(el).getByRole("button", { name: "Wake" }));
    expect(await screen.findByText("iQOO didn't answer. Check that it is on and near Wi-Fi, then open Phonepilot on it.")).toBeInTheDocument();
  });

  it("the large view: Take control opens it, it wakes a phone that isn't ready once by itself, Esc goes back", async () => {
    const db = createMockDb("two-phones");
    db.phones[0]!.power = "off";
    db.bringUpStepMs = 20;
    const m = mock(db);
    db.bringUpStepMs = 20;
    const { user } = renderApp("/phones/ph_iqoo");
    const p = await panel();
    await user.click(within(p).getByRole("button", { name: "Take control" }));
    expect(path()).toBe("/phones/ph_iqoo/screen");
    const view = await screen.findByRole("region", { name: "iQOO's screen, large" });
    await waitFor(() => expect(m.posts("/api/phones/ph_iqoo/wake")).toHaveLength(1));
    await waitFor(() => expect(db.phones[0]!.power).toBe("on"));
    await new Promise((r) => setTimeout(r, 50));
    expect(m.posts("/api/phones/ph_iqoo/wake")).toHaveLength(1);
    // The buttons carry their words here.
    expect(within(view).getByRole("button", { name: "Home" })).toHaveTextContent("Home");
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(path()).toBe("/phones/ph_iqoo"));
  });

  it("no Clicker serving the phone: the screen shows, input is off, and it says why", async () => {
    mock();
    renderApp("/phones/ph_iphone");
    const el = await screen.findByRole("application", { name: "iPhone's screen" });
    expect(el).toHaveAttribute("tabindex", "-1");
    expect(screen.getByText("The Phonepilot Keyboard is on iQOO. Choose Use it here to use iPhone from here.")).toBeInTheDocument();
    expect(screen.queryByRole("group", { name: "iPhone's buttons" })).not.toBeInTheDocument();
  });
});

describe("Leave it at home", () => {
  it("the unlock code is write-only: saved to the Clicker, then nowhere on the page", async () => {
    const { calls, db } = mock();
    const { user } = renderApp("/phones/ph_iqoo");
    const card = await screen.findByRole("region", { name: "Leave it at home" }).catch(() => null)
      ?? (await screen.findByText("Leave it at home")).closest("section")!;
    expect(card).toHaveTextContent("The Phonepilot Keyboard keeps it, not Phonepilot, and types it when iQOO is locked.");
    const input = within(card as HTMLElement).getByLabelText("Unlock code");
    expect(input).toHaveAttribute("type", "password");
    await user.type(input, "8642");
    await user.click(within(card as HTMLElement).getByRole("button", { name: "Save" }));
    expect(input).toHaveValue("");
    await waitFor(() => expect(calls.filter((c) => c.method === "PUT")).toEqual([{ method: "PUT", path: "/api/phones/ph_iqoo/passcode", body: { passcode: "8642" } }]));
    expect(await within(card as HTMLElement).findByText("Saved on the Phonepilot Keyboard.")).toBeInTheDocument();
    expect(db.phones[0]!.passcode).toBe("8642");
    expect(document.body.innerHTML).not.toContain("8642");
    expect(within(card as HTMLElement).getByText("Saved on the Phonepilot Keyboard", { selector: ".home-state" })).toBeInTheDocument();
    // Forget sends "" and the Clicker drops it.
    await user.click(within(card as HTMLElement).getByRole("button", { name: "Forget" }));
    await waitFor(() => expect(db.phones[0]!.passcode).toBeUndefined());
  });

  it("an older Clicker: one line says to update it, no field", async () => {
    const db = createMockDb("two-phones");
    db.clickers[0]!.fw = "0.3.0";
    mock(db);
    renderApp("/phones/ph_iqoo");
    expect(await screen.findByText("Update the Phonepilot Keyboard to 0.3.5 to unlock this phone by itself.")).toBeInTheDocument();
    expect(screen.queryByLabelText("Unlock code")).not.toBeInTheDocument();
  });

  it("iPhone: Teach learns where Start Sharing is; if it can't, the spot can be shown on the screen", async () => {
    const db = createMockDb("two-phones");
    db.clickers[0]!.activePhoneId = "ph_iphone";
    db.phones[1]!.scene = "home";
    db.phones[1]!.teachFails = true;
    const m = mock(db);
    const { user } = renderApp("/phones/ph_iphone");
    const el = await liveScreen("iPhone");
    expect(await screen.findByText("Start screen sharing by itself")).toBeInTheDocument();
    expect(screen.getByText("Keep it on its charger.")).toBeInTheDocument();
    expect(screen.getByText("Set Auto-Lock to Never (Settings → Display & Brightness). Locking can end screen sharing.")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Teach" }));
    expect(await screen.findByText("Couldn't find Start Sharing on the screen. If you can see it, show where it is instead.")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Show it on the screen" }));
    expect(screen.getByText("Click where Start Sharing is on the screen.")).toBeInTheDocument();
    click(el, 225, 700);
    // The iPhone's 460×1000 frame in a 450×1000 box: letterboxed above and below, so y is measured on the picture itself.
    await waitFor(() => expect(m.posts("/api/phones/ph_iphone/learn-share").at(-1)!.body).toEqual({ x: 0.5, y: 0.7044 }));
    expect(m.posts("/api/phones/ph_iphone/command")).toHaveLength(0);
    expect(await screen.findByText("Screen sharing starts by itself.")).toBeInTheDocument();
  });

  it("Android: nothing to start by hand", async () => {
    mock();
    renderApp("/phones/ph_iqoo");
    expect(await screen.findByText("Nothing to start by hand: Phonepilot wakes the screen itself.")).toBeInTheDocument();
    expect(screen.queryByText("Start screen sharing by itself")).not.toBeInTheDocument();
    expect(screen.queryByText("AssistiveTouch", { exact: false })).not.toBeInTheDocument();
  });

  it("iPhone: AssistiveTouch is left as it is unless the owner lets Phonepilot switch it (PUT …/hands)", async () => {
    const db = createMockDb("two-phones");
    db.clickers[0]!.activePhoneId = "ph_iphone";
    const m = mock(db);
    const { user } = renderApp("/phones/ph_iphone");
    expect(await screen.findByText("Left as it is")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Switch it for me" }));
    await waitFor(() => expect(m.calls.filter((c) => c.method === "PUT")).toEqual([{ method: "PUT", path: "/api/phones/ph_iphone/hands", body: { auto: true } }]));
    expect(await screen.findByText("Switched by Phonepilot")).toBeInTheDocument();
    expect(db.phones[1]!.handsAuto).toBe(true);
    await user.click(screen.getByRole("button", { name: "I keep it on" }));
    await waitFor(() => expect(db.phones[1]!.handsAuto).toBe(false));
  });
});
