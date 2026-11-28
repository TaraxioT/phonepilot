import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { mock, renderApp } from "./util";
import { FakeNotification } from "./setup";

/** The conversation item of one task (waits for it to appear). */
const taskOf = (runId: string) => waitFor(() => {
  const el = document.querySelector<HTMLElement>(`[data-run="${runId}"]`);
  if (!el) throw new Error(`no task ${runId}`);
  return el;
});
const composerBox = (phone: string) => screen.findByRole("textbox", { name: `Tell the AI what to do on ${phone}` });

describe("tasks", () => {
  it("⌘Enter sends; the task shows at once, the AI's steps and screenshots stream in, then the answer", async () => {
    const { posts, sim, db } = mock();
    const { user } = renderApp("/phones/ph_iqoo");
    const box = await composerBox("iQOO");
    await user.type(box, "Check the battery");
    await user.keyboard("{Meta>}{Enter}{/Meta}");

    await waitFor(() => expect(posts("/api/runs")).toHaveLength(1));
    expect(posts("/api/runs")[0]!.body).toEqual({ phoneId: "ph_iqoo", prompt: "Check the battery" });
    expect(box).toHaveValue("");
    const runId = db.runs.at(-1)!.id;
    const task = await taskOf(runId);
    expect(within(task).getByText("Check the battery")).toBeInTheDocument();
    expect(within(task).getByRole("status", { name: "The AI is working" })).toBeInTheDocument();
    expect(await screen.findByRole("button", { name: "Stop" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /^iQOO, AI is working…/ })).toBeInTheDocument();

    act(() => sim.playTaskNow(runId));
    expect(await within(task).findByRole("status", { name: "Answer" })).toHaveTextContent("The battery is at 82% and charging.");
    expect(within(task).getByText(/^Done · 2 steps/)).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole("button", { name: "Send" })).toBeInTheDocument());

    // Steps fold away when done; Show steps brings them back with their screenshots.
    await user.click(within(task).getByRole("button", { name: "Show steps" }));
    const steps = within(task).getByRole("list", { name: "Steps" });
    expect(within(steps).getAllByRole("listitem").map((li) => li.textContent)).toEqual(["Opened Settings", "Tapped the screen"]);
    await user.click(within(steps).getByRole("button", { name: /Open screenshot: After step 2 · tapped the screen/ }));
    const viewer = await screen.findByRole("dialog", { name: /Screenshot 2 of 2/ });
    const marker = within(viewer).getByTestId("tap-marker");
    expect(marker).toHaveAttribute("data-x", "0.5");
    expect(marker.style.top).toBe("41%");
  });

  it("while it works: a working bubble with live steps, the latest screenshot, and Stop (also ⌘.)", async () => {
    const { posts, sim, db } = mock("working");
    renderApp("/phones/ph_iqoo");
    const runId = db.runs.find((r) => r.status === "running")!.id;
    const task = await taskOf(runId);
    const bubble = await within(task).findByRole("article", { name: "The AI's steps" });
    expect(within(bubble).getByRole("status")).toHaveTextContent("Working · Step 03");
    expect(bubble).toHaveTextContent("Turning on Do Not Disturb…");
    // The step's thumbnail, and the latest screenshot as its own bubble under the working bubble.
    expect(within(task).getAllByRole("button", { name: /Open screenshot: After step 2 · tapped the screen/ })).toHaveLength(2);

    act(() => sim.emit(runId, { type: "action", action: { op: "tap_text", text: "Do Not Disturb", occurrence: 1, approve: false }, ok: true }));
    expect(await within(bubble).findByText("Tapped “Do Not Disturb”")).toBeInTheDocument();
    expect(within(bubble).getByRole("status")).toHaveTextContent("Working · Step 04");

    fireEvent.keyDown(window, { key: ".", metaKey: true });
    await waitFor(() => expect(posts("/api/phones/ph_iqoo/stop")).toHaveLength(1));
    expect(await screen.findByText("Stopped by you")).toBeInTheDocument();
    expect(await screen.findByText("The AI was stopped on iQOO. Your next task carries on.")).toBeInTheDocument();
  });

  it("a task that was already working when the page opened counts its earlier steps when it finishes", async () => {
    const { sim, db } = mock("working");
    renderApp("/phones/ph_iqoo");
    const runId = db.runs.find((r) => r.status === "running")!.id;
    const task = await taskOf(runId);
    const bubble = await within(task).findByRole("article", { name: "The AI's steps" });
    await waitFor(() => expect(within(bubble).getByRole("status")).toHaveTextContent("Working · Step 03"));
    act(() => sim.emit(runId, { type: "action", action: { op: "tap_text", text: "Do Not Disturb", occurrence: 1, approve: false }, ok: true }));
    await within(bubble).findByText("Tapped “Do Not Disturb”");
    act(() => sim.finish(runId, "succeeded", "Do Not Disturb is on."));
    expect(await within(task).findByRole("status", { name: "Answer" })).toHaveTextContent("Do Not Disturb is on.");
    await new Promise((r) => setTimeout(r, 50));
    expect(within(task).getByText(/^Done · 3 steps/)).toBeInTheDocument();
  });

  it("the Stop button stops; the next task resumes the phone first", async () => {
    const { posts, calls } = mock("working");
    const { user } = renderApp("/phones/ph_iqoo");
    await user.click(await screen.findByRole("button", { name: "Stop" }));
    await waitFor(() => expect(posts("/api/phones/ph_iqoo/stop")).toHaveLength(1));
    const box = await composerBox("iQOO");
    await waitFor(() => expect(screen.getByRole("button", { name: "Send" })).toBeInTheDocument());
    await user.type(box, "Open WhatsApp");
    await user.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(posts("/api/runs")).toHaveLength(1));
    const order = calls.filter((c) => c.method === "POST").map((c) => c.path);
    expect(order.indexOf("/api/phones/ph_iqoo/resume")).toBeLessThan(order.indexOf("/api/runs"));
  });

  it("needs_clicker is never an error: the banner takes the composer's place and the text is kept", async () => {
    const { db } = mock();
    const { user } = renderApp("/phones/ph_iqoo");
    const box = await composerBox("iQOO");
    // Another window moved the Clicker to the iPhone; this one hasn't heard yet.
    db.clickers[0]!.activePhoneId = "ph_iphone";
    await user.type(box, "Check the battery");
    await user.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(screen.getByRole("region", { name: "Composer" })).toHaveTextContent("Phonepilot Keyboard on iPhone"));
    const composer = screen.getByRole("region", { name: "Composer" });
    expect(within(composer).getByRole("button", { name: "Use it here" })).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.queryByText(/needs_clicker/)).not.toBeInTheDocument();
    await user.click(within(composer).getByRole("button", { name: "Use it here" }));
    expect(await composerBox("iQOO")).toHaveValue("Check the battery");
  });

  it("a task that can't start says why in plain words, with Retry", async () => {
    const { db, posts } = mock();
    db.runner.online = false;
    const { user } = renderApp("/phones/ph_iqoo");
    await user.type(await composerBox("iQOO"), "Check the battery");
    await user.click(screen.getByRole("button", { name: "Send" }));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Not sent. The AI isn't running on your computer. Start the AI on your Mac, then try again.");
    db.runner.online = true;
    await user.click(within(alert).getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(posts("/api/runs")).toHaveLength(2));
    await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
  });

  it("suggestion chips fill the composer; they never send", async () => {
    const { posts } = mock();
    const { user } = renderApp("/phones/ph_iqoo");
    const chips = await screen.findByRole("list", { name: "Suggestions" });
    await user.click(within(chips).getByRole("button", { name: "Turn on Do Not Disturb" }));
    expect(await composerBox("iQOO")).toHaveValue("Turn on Do Not Disturb");
    expect(posts("/api/runs")).toHaveLength(0);
  });

  it("asks for notifications on the first send, and notifies when a task finishes on a phone you aren't looking at", async () => {
    const { sim, db } = mock();
    const { user } = renderApp("/phones/ph_iqoo");
    await user.type(await composerBox("iQOO"), "Check the battery");
    await user.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(FakeNotification.requestPermission).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(db.runs.at(-1)!.prompt).toBe("Check the battery"));
    const runId = db.runs.at(-1)!.id;
    await screen.findByRole("button", { name: "Stop" });

    // Look at the iPhone while the iQOO finishes.
    await user.click(screen.getByRole("link", { name: /^iPhone/ }));
    await screen.findByRole("heading", { level: 1, name: "iPhone" });
    act(() => sim.playTaskNow(runId));
    await waitFor(() => expect(FakeNotification.shown).toEqual([{ title: "Done on iQOO", body: "The battery is at 82% and charging. It will be full by 11:20." }]));

    // …and the iQOO row has an unread badge until it is opened.
    const row = await screen.findByRole("link", { name: /^iQOO, .*1 unread$/ });
    expect(within(row).getByText("1")).toBeInTheDocument();
    await user.click(row);
    await waitFor(() => expect(screen.getByRole("link", { name: /^iQOO/ }).getAttribute("aria-label")).not.toMatch(/unread/));
  });

  it("a routine that started elsewhere (a schedule) shows up live in the conversation", async () => {
    const { sim, db, hubs } = mock();
    renderApp("/phones/ph_iqoo");
    await composerBox("iQOO");
    act(() => {
      const runId = "run_sched";
      db.runs.push({ id: runId, rigId: "clk_f429", kind: "recipe", status: "running", prompt: null, recipeId: "rcp_01", recipeVersion: 1,
        summary: null, startedAt: Date.now(), endedAt: null, phoneId: "ph_iqoo", phoneName: "iQOO" });
      db.hubs.get("clk_f429")!.activeRunId = runId;
      hubs.pushStatus("clk_f429");
      sim.emit(runId, { type: "recipe_step", index: 0, ok: true });
    });
    expect(await screen.findByText("Routine: SMS myself")).toBeInTheDocument();
    expect(await screen.findByText("Step 1")).toBeInTheDocument();
  });
});
