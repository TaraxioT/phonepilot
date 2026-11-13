import { screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import { appendEvent, createMockDb, FIXTURE_FRAME_KEY } from "../src/mocks/db";
import { pushToRig } from "../src/mocks/handlers";
import { mock, renderApp } from "./util";

beforeEach(() => localStorage.clear());

/** The default db with iQOO 11 idle, so a task can start. */
function idleDb() {
  const db = createMockDb();
  db.rigs[0]!.status = { ...db.rigs[0]!.status, activeRunId: null };
  const run = db.runs.find((r) => r.id === "run_01")!;
  Object.assign(run, { status: "succeeded", endedAt: run.startedAt + 60_000, summary: "Alarm set for 7:00." });
  return db;
}

describe("home: the task page", () => {
  it("has the big task box, picks the online phone, and fills the box from a suggestion", async () => {
    mock(idleDb());
    const { user } = renderApp("/");
    const box = await screen.findByLabelText("What should your phone do?");
    const phones = screen.getByRole("radiogroup", { name: "Phone" });
    expect(within(phones).getByRole("radio", { name: /iQOO 11/ })).toBeChecked();
    expect(within(phones).getByRole("radio", { name: /iPhone 16 Pro/ })).not.toBeChecked();
    expect(within(phones).getByText("iPhone 16 Pro")).toHaveAttribute("data-state", "warn");

    const chips = screen.getByRole("list", { name: "Suggestions" });
    for (const s of ["What Android version am I on?", "Set an alarm for 7:00", "Turn on Do Not Disturb"]) {
      expect(within(chips).getByRole("button", { name: s })).toBeInTheDocument();
    }
    await user.click(within(chips).getByRole("button", { name: "Turn on Do Not Disturb" }));
    expect(box).toHaveValue("Turn on Do Not Disturb");
    expect(box).toHaveFocus();
  });

  it("sends the task and shows it live: screenshot, steps, then the answer", async () => {
    const { posts } = mock(idleDb());
    const { user } = renderApp("/");
    await user.type(await screen.findByLabelText("What should your phone do?"), "What Android version am I on?");
    await user.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(posts("/api/runs")).toHaveLength(1));
    expect(posts("/api/runs")[0]!.body).toEqual({ rigId: "rig_01", prompt: "What Android version am I on?" });

    const task = await screen.findByRole("region", { name: "Task" });
    expect(await within(task).findByRole("heading", { name: "What Android version am I on?" })).toBeInTheDocument();
    expect(screen.getByLabelText("What should your phone do?")).toHaveValue("");
    const runId = posts("/api/runs").length && (await within(task).findByRole("link", { name: "Full timeline" })).getAttribute("href")!.split("/").pop()!;

    const ev = (seq: number, event: object) => pushToRig("rig_01", { t: "event", event: { runId, seq, ts: Date.now(), event } as never });
    ev(2, { type: "agent_text", text: "Opening Settings." });
    ev(3, { type: "action", action: { op: "tap", x: 0.5, y: 0.5 }, ok: true });
    ev(4, { type: "frame", frameKey: FIXTURE_FRAME_KEY, w: 460, h: 1024 });
    const steps = within(task).getByRole("list", { name: "Steps" });
    expect(await within(steps).findByText("Opening Settings.")).toBeInTheDocument();
    expect(await within(task).findByRole("img", { name: "Latest screenshot of the phone" })).toBeInTheDocument();
    expect(within(task).getByTestId("tap-marker")).toHaveAttribute("data-x", "0.5");

    ev(5, { type: "done", outcome: "succeeded", summary: "You're on Android 15." });
    expect(await within(task).findByRole("status", { name: "Answer" })).toHaveTextContent("You're on Android 15.");
  });

  it("a busy phone can't take a new task; there is nothing to approve, and the kill switch is here", async () => {
    const { calls } = mock();
    renderApp("/");
    const task = await screen.findByRole("region", { name: "Task" });
    expect(await within(task).findByRole("heading", { name: "Set an alarm for 7:00" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Send" })).toBeDisabled();
    expect(screen.getByText(/busy with a task/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Approve" })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /Approvals/ })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Lift cover to stop" })).toBeInTheDocument();
    await new Promise((r) => setTimeout(r, 50));
    // The approval routes still exist on the server; the UI never calls them.
    expect(calls.filter((c) => c.path.startsWith("/api/approvals"))).toHaveLength(0);
  });

  it("an older task's approval events read as plain steps, with no buttons", async () => {
    const db = idleDb();
    appendEvent(db, "run_01", { type: "approval", approvalId: "apr_01", status: "approved", summary: "Tap 'Save' in Clock" });
    appendEvent(db, "run_01", { type: "done", outcome: "succeeded", summary: "Alarm set for 7:00." });
    mock(db);
    const { user } = renderApp("/");
    const steps = await screen.findByRole("list", { name: "Steps" });
    expect(await within(steps).findByText("Approved: Tap 'Save' in Clock")).toBeInTheDocument();
    expect(within(screen.getByRole("region", { name: "Task" })).queryByRole("button")).not.toBeInTheDocument();

    await user.click(screen.getByRole("link", { name: "Full timeline" }));
    const line = await screen.findByText("Tap 'Save' in Clock");
    expect(line.closest("li")).not.toBeNull();
    expect(within(line.closest("li")!).queryByRole("link")).not.toBeInTheDocument();
    expect(within(line.closest("li")!).queryByRole("button")).not.toBeInTheDocument();
  });

  it("with no phones yet, the task page leads straight to Add phone", async () => {
    const db = createMockDb();
    db.rigs = [];
    db.runs = [];
    const { posts } = mock(db);
    const { user } = renderApp("/");
    expect(await screen.findByRole("heading", { name: "Add your first phone" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Add phone" }));
    const card = await screen.findByRole("region", { name: "Add phone" });
    expect(posts("/api/rigs")).toHaveLength(1);
    expect(within(card).getByRole("img", { name: "Pairing QR code" })).toBeInTheDocument();
  });

  it("an old /approvals link lands on the task page", async () => {
    mock(idleDb());
    renderApp("/approvals");
    expect(await screen.findByLabelText("What should your phone do?")).toBeInTheDocument();
  });

  it("remembers the last phone picked", async () => {
    localStorage.setItem("esp-auto:rig", "rig_02");
    mock(idleDb());
    const { user } = renderApp("/");
    const phones = await screen.findByRole("radiogroup", { name: "Phone" });
    expect(within(phones).getByRole("radio", { name: /iPhone 16 Pro/ })).toBeChecked();
    expect(screen.getByRole("list", { name: "Suggestions" })).toHaveTextContent("What iOS version am I on?");
    expect(screen.getByText(/iPhone 16 Pro is paused/)).toBeInTheDocument();
    await user.click(within(phones).getByRole("radio", { name: /iQOO 11/ }));
    expect(localStorage.getItem("esp-auto:rig")).toBe("rig_01");
  });

  it("History and Routines are one click away; Ask again refills the task box", async () => {
    mock(idleDb());
    const { user } = renderApp("/");
    const nav = await screen.findByRole("navigation", { name: "Main" });
    expect(within(nav).getByRole("link", { name: "Routines" })).toHaveAttribute("href", "/recipes");
    await user.click(within(nav).getByRole("link", { name: "History" }));
    const history = await screen.findByRole("list", { name: "History" });
    const alarm = await within(history).findByRole("article", { name: "Set an alarm for 7:00" });
    expect(alarm).toHaveTextContent("Alarm set for 7:00.");
    expect(await within(history).findByRole("article", { name: "SMS myself v2" })).toHaveTextContent("Routine");
    await user.click(within(alarm).getByRole("link", { name: "Ask again: Set an alarm for 7:00" }));
    expect(await screen.findByLabelText("What should your phone do?")).toHaveValue("Set an alarm for 7:00");
    expect(screen.getByRole("radio", { name: /iQOO 11/ })).toBeChecked();
  });
});

describe("home: agent runner", () => {
  it("shows the runner online with its host", async () => {
    mock(idleDb());
    renderApp("/");
    const runner = await screen.findByLabelText("Agent runner");
    expect(within(runner).getByText("Agent runner")).toHaveAttribute("data-state", "ok");
    expect(runner).toHaveTextContent("Online on Mac");
  });

  it("explains an offline runner, and shows the clear error when a start is refused", async () => {
    const db = idleDb();
    db.runner = { online: false, activeRunIds: [] };
    mock(db);
    const { user } = renderApp("/");
    const note = await screen.findByLabelText("Agent runner");
    expect(within(note).getByText("Agent runner")).toHaveAttribute("data-state", "warn");
    expect(note).toHaveTextContent("Offline");
    expect(note).toHaveTextContent("Start it on your Mac to run the agent. Routine replays still work.");

    await user.type(screen.getByLabelText("What should your phone do?"), "Set an alarm for 7:00");
    await user.click(screen.getByRole("button", { name: "Send" }));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("runner_offline");
    expect(alert).toHaveTextContent("Start it on your Mac to run the agent.");
  });
});
