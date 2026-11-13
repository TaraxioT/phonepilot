import { screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { approvalTiming } from "../src/components/ApprovalCard";
import { createMockDb, FIXTURE_FRAME_KEY } from "../src/mocks/db";
import { pushToRig } from "../src/mocks/handlers";
import { mock, renderApp } from "./util";

const ARM = approvalTiming.armMs;
beforeEach(() => {
  approvalTiming.armMs = 0;
  localStorage.clear();
});
afterEach(() => void (approvalTiming.armMs = ARM));

/** The default db with iQOO 11 idle, so a task can start. */
function idleDb() {
  const db = createMockDb();
  db.rigs[0]!.status = { ...db.rigs[0]!.status, activeRunId: null };
  const run = db.runs.find((r) => r.id === "run_01")!;
  Object.assign(run, { status: "succeeded", endedAt: run.startedAt + 60_000, summary: "Alarm set for 7:00." });
  db.approvals.length = 0;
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

  it("shows a pending approval inline and sends the decision", async () => {
    const { posts } = mock();
    const { user } = renderApp("/");
    const task = await screen.findByRole("region", { name: "Task" });
    const card = await within(task).findByRole("article", { name: "Tap 'Send' in Messages" });
    // The phone is busy with that task, so a new one can't start.
    expect(screen.getByRole("button", { name: "Send" })).toBeDisabled();
    expect(screen.getByText(/busy with a task/)).toBeInTheDocument();
    await user.click(within(card).getByRole("button", { name: "Approve" }));
    await waitFor(() => expect(posts("/api/approvals/apr_01")).toHaveLength(1));
    expect(posts("/api/approvals/apr_01")[0]!.body).toEqual({ decision: "approved" });
    // The kill switch is on this page too.
    expect(screen.getByRole("button", { name: "Lift cover to stop" })).toBeInTheDocument();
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
