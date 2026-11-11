import { APPROVAL_TTL_MS, Approval } from "@esp-auto/contracts";
import { screen, waitFor, within } from "@testing-library/react";
import { http, HttpResponse } from "msw/http";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { approvalTiming } from "../src/components/ApprovalCard";
import { createMockDb } from "../src/mocks/db";
import { pushToRig } from "../src/mocks/handlers";
import { server } from "./setup";
import { mock, renderApp } from "./util";

const ARM = approvalTiming.armMs;
beforeEach(() => void (approvalTiming.armMs = 0));
afterEach(() => void (approvalTiming.armMs = ARM));

describe("approvals", () => {
  it("pending approval appears live from the rig socket", async () => {
    const { db } = mock();
    renderApp("/approvals");
    await screen.findByRole("article", { name: "Tap 'Send' in Messages" });
    await waitFor(() => expect(db.approvals).toHaveLength(1));
    const fresh = Approval.parse({ id: "apr_02", runId: "run_01", rigId: "rig_01", summary: "Tap 'Pay' in Wallet", frameKey: null,
      status: "pending", createdAt: Date.now(), decidedAt: null });
    db.approvals.push(fresh);
    // Nothing polls: the card must arrive because of the socket event.
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByRole("article", { name: "Tap 'Pay' in Wallet" })).not.toBeInTheDocument();
    pushToRig("rig_01", { t: "event", event: { runId: "run_01", seq: 50, ts: Date.now(), event: { type: "approval", approvalId: "apr_02", status: "pending", summary: fresh.summary } } });
    expect(await screen.findByRole("article", { name: "Tap 'Pay' in Wallet" })).toBeInTheDocument();
  });

  it("approve posts once even on double click", async () => {
    const { posts } = mock();
    const { user } = renderApp("/approvals");
    const card = await screen.findByRole("article", { name: "Tap 'Send' in Messages" });
    const approve = within(card).getByRole("button", { name: "Approve" });
    await user.dblClick(approve);
    const decided = await screen.findByRole("region", { name: "Decided" });
    const done = await within(decided).findByRole("article", { name: "Tap 'Send' in Messages" });
    expect(within(done).getByRole("status")).toHaveTextContent("Approved");
    expect(posts("/api/approvals/apr_01")).toHaveLength(1);
    expect(posts("/api/approvals/apr_01")[0]!.body).toEqual({ decision: "approved" });
    expect(within(done).queryByRole("button")).not.toBeInTheDocument();
    expect(screen.getAllByRole("article", { name: "Tap 'Send' in Messages" })).toHaveLength(1);
  });

  it("approve stays disabled until the card has been on screen briefly", async () => {
    approvalTiming.armMs = 300;
    mock();
    renderApp("/approvals");
    const card = await screen.findByRole("article", { name: "Tap 'Send' in Messages" });
    expect(within(card).getByRole("button", { name: "Approve" })).toBeDisabled();
    expect(within(card).getByRole("button", { name: "Deny" })).toBeEnabled();
    await waitFor(() => expect(within(card).getByRole("button", { name: "Approve" })).toBeEnabled());
  });

  it("expired approval shows expired and no buttons", async () => {
    const db = createMockDb();
    db.approvals[0]!.createdAt = Date.now() - APPROVAL_TTL_MS - 1000;
    mock(db);
    // A server that hasn't swept it yet still reports "pending"; the card must still read it as expired.
    server.use(http.get("/api/approvals", () => HttpResponse.json({ approvals: db.approvals })));
    renderApp("/approvals");
    const card = await screen.findByRole("article", { name: "Tap 'Send' in Messages" });
    expect(within(card).getByRole("status")).toHaveTextContent("Expired");
    expect(within(card).queryByRole("button")).not.toBeInTheDocument();
  });

  it("deny posts denied and shows the error code if the server refuses", async () => {
    mock();
    server.use(http.post("/api/approvals/:id", () => HttpResponse.json({ error: "bad_request", detail: "approval is already approved" }, { status: 409 })));
    const { user } = renderApp("/approvals");
    const card = await screen.findByRole("article", { name: "Tap 'Send' in Messages" });
    await user.click(within(card).getByRole("button", { name: "Deny" }));
    expect(await within(card).findByRole("alert")).toHaveTextContent("bad_request");
  });
});
