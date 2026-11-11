import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { createMockDb } from "../src/mocks/db";
import { pushToRig } from "../src/mocks/handlers";
import { mock, renderApp } from "./util";

const idleDb = () => {
  const db = createMockDb();
  db.rigs[0]!.status = { ...db.rigs[0]!.status, activeRunId: null };
  return db;
};

describe("runs", () => {
  it("submitting a prompt navigates to /runs/:id", async () => {
    const { calls } = mock(idleDb());
    const { user } = renderApp("/runs/new?rig=rig_01");
    await user.type(await screen.findByLabelText("What should the phone do?"), "Turn on Do Not Disturb");
    await user.click(screen.getByRole("button", { name: "Start run" }));
    expect(await screen.findByRole("heading", { name: "Turn on Do Not Disturb" })).toBeInTheDocument();
    const post = calls.find((c) => c.method === "POST" && c.path === "/api/runs");
    expect(post?.body).toEqual({ rigId: "rig_01", prompt: "Turn on Do Not Disturb" });
    expect(screen.getAllByText(/^run_\d{4}$/).length).toBeGreaterThan(0);
  });

  it("shows the error code when the rig is busy", async () => {
    mock();
    const { user } = renderApp("/runs/new?rig=rig_01");
    await user.type(await screen.findByLabelText("What should the phone do?"), "Open Settings");
    await user.click(screen.getByRole("button", { name: "Start run" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("busy");
  });

  it("timeline renders action, frame and agent_text events in seq order", async () => {
    const db = createMockDb();
    db.events.set("run_01", [...db.events.get("run_01")!].reverse()); // server order must not matter
    mock(db);
    renderApp("/runs/run_01");
    const timeline = await screen.findByRole("list", { name: "Timeline" });
    const items = within(timeline).getAllByRole("listitem");
    const seqs = items.map((li) => Number(li.getAttribute("data-seq")));
    expect(seqs).toEqual([...seqs].sort((a, b) => a - b));
    const kinds = items.map((li) => li.getAttribute("data-kind"));
    expect(kinds).toContain("action");
    expect(kinds).toContain("frame");
    expect(kinds).toContain("agent_text");
    expect(kinds.indexOf("agent_text")).toBeLessThan(kinds.indexOf("frame"));
    expect(within(items[1]!).getByText("Opening Clock to set the alarm.")).toBeInTheDocument();
  });

  it("tap actions draw a marker at normalized x,y on the following frame", async () => {
    mock();
    renderApp("/runs/run_01");
    const timeline = await screen.findByRole("list", { name: "Timeline" });
    const tap = within(timeline).getAllByRole("listitem").find((li) => li.getAttribute("data-kind") === "action" && li.textContent?.includes("0.42"))!;
    const next = tap.nextElementSibling as HTMLElement;
    expect(next.getAttribute("data-kind")).toBe("frame");
    const marker = within(next).getByTestId("tap-marker");
    expect(marker).toHaveAttribute("data-x", "0.42");
    expect(marker).toHaveAttribute("data-y", "0.31");
    expect(marker.style.left).toBe("42%");
    expect(marker.style.top).toBe("31%");
  });

  it("done event shows outcome and summary", async () => {
    mock();
    renderApp("/runs/run_02");
    const done = await screen.findByRole("status", { name: "Outcome" });
    expect(done).toHaveTextContent("Failed");
    expect(done).toHaveTextContent("expect 'Start chat' timed out");
  });

  it("live events from the rig socket join the timeline", async () => {
    mock();
    renderApp("/runs/run_01");
    await screen.findByRole("list", { name: "Timeline" });
    await screen.findByText("Live");
    pushToRig("rig_01", { t: "event", event: { runId: "run_01", seq: 99, ts: Date.now(), event: { type: "done", outcome: "succeeded", summary: "Alarm set for 7:00." } } });
    await waitFor(() => expect(screen.getByRole("status", { name: "Outcome" })).toHaveTextContent("Alarm set for 7:00."));
  });
});
