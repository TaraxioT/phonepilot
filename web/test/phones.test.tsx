import { screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import { createMockDb } from "../src/mocks/db";
import { connectMockRigPhone } from "../src/mocks/handlers";
import { mock, renderApp } from "./util";

beforeEach(() => localStorage.clear());

/** The default db with the board free (no run), so phones can be switched. */
function idleDb() {
  const db = createMockDb();
  db.rigs[0]!.status = { ...db.rigs[0]!.status, activeRunId: null };
  return db;
}

async function phonesCard() {
  return screen.findByRole("region", { name: "Phones on this board" });
}
const row = (card: HTMLElement, name: string) => within(card).getByRole("listitem", { name });

describe("phones on this board", () => {
  it("lists every phone on the board: online lamp, platform, and which one is active", async () => {
    mock(idleDb());
    renderApp("/rigs/rig_01");
    const card = await phonesCard();
    const iqoo = row(card, "iQOO 11");
    expect(within(iqoo).getByText("iQOO 11")).toHaveAttribute("data-state", "ok");
    expect(within(iqoo).getByText("Android")).toBeInTheDocument();
    expect(within(iqoo).getByText("Active")).toBeInTheDocument();
    expect(within(iqoo).queryByRole("button", { name: "Use this phone" })).not.toBeInTheDocument();

    const iphone = row(card, "iPhone 16 Pro");
    expect(within(iphone).getByText("iPhone 16 Pro")).toHaveAttribute("data-state", "off");
    expect(within(iphone).getByText("iPhone")).toBeInTheDocument();
    expect(within(iphone).queryByText("Active")).not.toBeInTheDocument();
    expect(within(iphone).getByRole("button", { name: "Use this phone" })).toBeEnabled();
  });

  it("switching asks first, then posts active-phone, moves Active, and shows the iPhone's one-time step", async () => {
    const { posts, db } = mock(idleDb());
    const { user } = renderApp("/rigs/rig_01");
    const card = await phonesCard();
    await user.click(within(row(card, "iPhone 16 Pro")).getByRole("button", { name: "Use this phone" }));

    const confirm = within(card).getByRole("group", { name: "Switch phones" });
    expect(confirm).toHaveTextContent("The board restarts as a mouse for iPhone 16 Pro. iQOO 11 loses it until you switch back.");
    expect(posts("/api/rigs/rig_01/active-phone")).toHaveLength(0);
    await user.click(within(confirm).getByRole("button", { name: "Switch to iPhone 16 Pro" }));

    await waitFor(() => expect(posts("/api/rigs/rig_01/active-phone")).toHaveLength(1));
    expect(posts("/api/rigs/rig_01/active-phone")[0]!.body).toEqual({ phoneId: "ph_02" });
    await waitFor(() => expect(within(row(card, "iPhone 16 Pro")).getByText("Active")).toBeInTheDocument());
    expect(within(row(card, "iQOO 11")).queryByText("Active")).not.toBeInTheDocument();
    expect(within(row(card, "iQOO 11")).getByRole("button", { name: "Use this phone" })).toBeInTheDocument();
    expect(within(card).queryByRole("group", { name: "Switch phones" })).not.toBeInTheDocument();
    expect(within(card).getByRole("status", { name: "Next step" })).toHaveTextContent(
      "On the iPhone: Settings → Bluetooth → pair the board (name ends in -A), then turn on AssistiveTouch. You only do this once.");
    expect(db.rigs[0]!.status.bridge.mode).toBe("abs_mouse");
    expect(document.querySelector(".crumbs")).toHaveTextContent("Phones / iOS");

    // And back: the board becomes a touch screen again; the iQOO needs nothing.
    await user.click(within(row(card, "iQOO 11")).getByRole("button", { name: "Use this phone" }));
    expect(within(card).getByRole("group", { name: "Switch phones" }))
      .toHaveTextContent("The board restarts as a touch screen for iQOO 11. iPhone 16 Pro loses it until you switch back.");
    await user.click(within(card).getByRole("button", { name: "Switch to iQOO 11" }));
    await waitFor(() => expect(within(row(card, "iQOO 11")).getByText("Active")).toBeInTheDocument());
    expect(within(card).getByRole("status", { name: "Next step" })).toHaveTextContent("The iQOO 11 reconnects to the board by itself.");
    expect(posts("/api/rigs/rig_01/active-phone")[1]!.body).toEqual({ phoneId: "ph_01" });
  });

  it("Cancel drops the confirm without a request", async () => {
    const { posts } = mock(idleDb());
    const { user } = renderApp("/rigs/rig_01");
    const card = await phonesCard();
    await user.click(within(row(card, "iPhone 16 Pro")).getByRole("button", { name: "Use this phone" }));
    await user.click(within(card).getByRole("button", { name: "Cancel" }));
    expect(within(card).queryByRole("group", { name: "Switch phones" })).not.toBeInTheDocument();
    expect(posts("/api/rigs/rig_01/active-phone")).toHaveLength(0);
  });

  it("can't switch during a run: the button is disabled and says why", async () => {
    mock(); // rig_01 has run_01 active
    renderApp("/rigs/rig_01");
    const card = await phonesCard();
    expect(within(row(card, "iPhone 16 Pro")).getByRole("button", { name: "Use this phone" })).toBeDisabled();
    expect(within(card).getByText("A task is running. Switch phones when it finishes, or stop it.")).toBeInTheDocument();
  });

  it("shows the hub's busy error when a run starts between asking and confirming", async () => {
    const { db } = mock(idleDb());
    const { user } = renderApp("/rigs/rig_01");
    const card = await phonesCard();
    await user.click(within(row(card, "iPhone 16 Pro")).getByRole("button", { name: "Use this phone" }));
    db.rigs[0]!.status = { ...db.rigs[0]!.status, activeRunId: "run_01" }; // the hub knows; this page hasn't heard yet
    await user.click(within(card).getByRole("button", { name: "Switch to iPhone 16 Pro" }));
    expect(await within(card).findByRole("alert")).toHaveTextContent("busy");
    expect(within(row(card, "iQOO 11")).getByText("Active")).toBeInTheDocument();
  });

  it("Add another phone: POST /phones, a QR of the pairing link, and the lamp turns ok when that phone connects", async () => {
    const { posts, db } = mock(idleDb());
    const { user } = renderApp("/rigs/rig_01");
    const card = await phonesCard();
    await user.click(within(card).getByRole("button", { name: "Add another phone to this board" }));

    const pairing = await within(card).findByRole("region", { name: "Add another phone" });
    expect(posts("/api/rigs/rig_01/phones")).toHaveLength(1);
    expect(posts("/api/rigs/rig_01/phones")[0]!.body).toEqual({});
    const link = within(pairing).getByLabelText("Pairing link").textContent!;
    expect(link).toMatch(/^http:\/\/localhost(:\d+)?\/pair#r=rig_01&t=pt_/);
    await waitFor(() => expect(within(pairing).getByRole("img", { name: "Pairing QR code" })).toHaveAttribute("data-value", link));
    const lamp = within(pairing).getByRole("status", { name: "Phone connection" });
    expect(lamp).toHaveAttribute("data-state", "working");

    const added = db.rigs[0]!.status.phones!.at(-1)!;
    expect(added.active).toBe(false);
    connectMockRigPhone(db, "rig_01", added.id, "android");
    await waitFor(() => expect(lamp).toHaveAttribute("data-state", "ok"));
    expect(lamp).toHaveTextContent("Phone connected");
    expect(within(row(card, added.name)).getByText(added.name)).toHaveAttribute("data-state", "ok");

    await user.click(within(pairing).getByRole("button", { name: "Done" }));
    expect(within(card).queryByRole("region", { name: "Add another phone" })).not.toBeInTheDocument();
    expect(within(card).getByRole("button", { name: "Add another phone to this board" })).toBeInTheDocument();
  });

  it("an inactive phone can be removed (asks first); the active phone has no Remove", async () => {
    const { calls, db } = mock(idleDb());
    const { user } = renderApp("/rigs/rig_01");
    const card = await phonesCard();
    expect(within(row(card, "iQOO 11")).queryByRole("button", { name: "Remove" })).not.toBeInTheDocument();
    await user.click(within(row(card, "iPhone 16 Pro")).getByRole("button", { name: "Remove" }));

    const confirm = within(card).getByRole("group", { name: "Remove phone" });
    expect(confirm).toHaveTextContent("iPhone 16 Pro is unpaired from this board and PhoneBridge on it stops working with the board.");
    expect(calls.filter((c) => c.method === "DELETE")).toHaveLength(0);
    await user.click(within(confirm).getByRole("button", { name: "Remove iPhone 16 Pro" }));

    await waitFor(() => expect(within(card).queryByRole("listitem", { name: "iPhone 16 Pro" })).not.toBeInTheDocument());
    expect(calls.filter((c) => c.method === "DELETE").map((c) => c.path)).toEqual(["/api/rigs/rig_01/phones/ph_02"]);
    expect(within(card).queryByRole("group", { name: "Remove phone" })).not.toBeInTheDocument();
    expect(db.rigs[0]!.status.phones!.map((p) => p.id)).toEqual(["ph_01"]);
    expect(row(card, "iQOO 11")).toBeInTheDocument();
  });

  it("Remove can be cancelled without a request, and works during a run", async () => {
    const { calls } = mock(); // rig_01 has run_01 active
    const { user } = renderApp("/rigs/rig_01");
    const card = await phonesCard();
    const remove = within(row(card, "iPhone 16 Pro")).getByRole("button", { name: "Remove" });
    expect(remove).toBeEnabled();
    await user.click(remove);
    await user.click(within(within(card).getByRole("group", { name: "Remove phone" })).getByRole("button", { name: "Cancel" }));
    expect(within(card).queryByRole("group", { name: "Remove phone" })).not.toBeInTheDocument();
    expect(calls.filter((c) => c.method === "DELETE")).toHaveLength(0);
  });

  it("the hub's refusal (409 conflict) is shown with its reason", async () => {
    const { db } = mock(idleDb());
    const { user } = renderApp("/rigs/rig_01");
    const card = await phonesCard();
    await user.click(within(row(card, "iPhone 16 Pro")).getByRole("button", { name: "Remove" }));
    // Someone switched the board to the iPhone elsewhere; this page hasn't heard yet.
    db.rigs[0]!.status.phones = db.rigs[0]!.status.phones!.map((p) => ({ ...p, active: p.id === "ph_02" }));
    await user.click(within(card).getByRole("button", { name: "Remove iPhone 16 Pro" }));
    const alert = await within(card).findByRole("alert");
    expect(alert).toHaveTextContent("conflict");
    expect(alert).toHaveTextContent("iPhone 16 Pro has the board.");
  });

  it("phone chips and the Phones list show the active phone when it isn't the rig's namesake", async () => {
    const db = idleDb();
    db.rigs[0]!.status.phones = db.rigs[0]!.status.phones!.map((p) => ({ ...p, active: p.id === "ph_02" }));
    mock(db);
    const { unmount } = renderApp("/");
    const chips = await screen.findByRole("radiogroup", { name: "Phone" });
    expect(within(chips).getByRole("radio", { name: /iQOO 11 · iPhone 16 Pro/ })).toBeInTheDocument();
    expect(within(chips).getByText("iPhone 16 Pro")).toBeInTheDocument(); // rig_02 is its own namesake: no suffix
    unmount();

    renderApp("/rigs");
    const card = await screen.findByRole("article", { name: "iQOO 11" });
    expect(within(card).getByRole("heading", { name: "iQOO 11 · iPhone 16 Pro" })).toBeInTheDocument();
    expect(within(card).getByText("iOS")).toBeInTheDocument();
  });
});
