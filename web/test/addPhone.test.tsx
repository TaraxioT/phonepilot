import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { mock, path, renderApp } from "./util";

describe("Add phone", () => {
  it("shows a code for the pairing link, ticks each setup step live, then Attach Clicker goes on to the Clicker", async () => {
    const { posts, sim, db } = mock("first-run");
    const { user } = renderApp("/");
    await screen.findByRole("heading", { name: "Add your first phone" });
    await user.click(within(screen.getByRole("main")).getByRole("button", { name: "Add phone" }));

    const sheet = await screen.findByRole("dialog", { name: "Add phone" });
    await waitFor(() => expect(posts("/api/phones")).toHaveLength(1));
    const phoneId = db.phones[0]!.id;
    const qr = await within(sheet).findByRole("img", { name: "Code for the phone's camera" });
    await waitFor(() => expect(qr.getAttribute("data-value")).toMatch(new RegExp(`^${location.origin}/pair#p=${phoneId}&t=pt[0-9a-f]+$`)));

    const steps = await within(sheet).findByRole("list", { name: "Setup steps" });
    await waitFor(() => expect(within(steps).getByRole("listitem", { name: "Linked to Phonepilot: waiting" })).toBeInTheDocument());

    // The phone scans the code: PhoneBridge links, and the step ticks over the phone's UI socket.
    act(() => sim.scan(phoneId, "android"));
    expect(await within(steps).findByRole("listitem", { name: "Linked to Phonepilot: done" })).toHaveTextContent("Linked as iQOO");
    expect(within(steps).getByRole("listitem", { name: "AI can see the screen: waiting" })).toBeInTheDocument();
    expect(within(sheet).getByRole("button", { name: "Open iQOO" })).toBeInTheDocument();

    act(() => sim.allowScreen(phoneId));
    expect(await within(steps).findByRole("listitem", { name: "AI can see the screen: done" })).toBeInTheDocument();
    act(() => sim.allowPermissions(phoneId));
    expect(await within(steps).findByRole("listitem", { name: "Notifications on: done" })).toBeInTheDocument();
    expect(within(sheet).getByRole("status")).toHaveTextContent("iQOO is linked. Next: attach a Phonepilot Keyboard.");

    // The next step is the Clicker: the sheet stays on it instead of closing by itself.
    await new Promise((r) => setTimeout(r, 1_500));
    expect(screen.getByRole("dialog", { name: "Add phone" })).toBeInTheDocument();
    await user.click(within(sheet).getByRole("button", { name: "Attach Phonepilot Keyboard" }));
    expect(screen.queryByRole("dialog", { name: "Add phone" })).not.toBeInTheDocument();
    expect(path()).toBe(`/phones/${phoneId}`);
    const attach = await screen.findByRole("dialog", { name: "Attach Phonepilot Keyboard" });
    expect(attach).toHaveTextContent(`Pick the Phonepilot Keyboard for iQOO.`);
    await user.click(within(attach).getByRole("button", { name: "Close" }));
    const composer = await screen.findByRole("region", { name: "Composer" });
    expect(composer).toHaveTextContent("Attach a Phonepilot Keyboard so the AI can tap");
    expect(within(composer).getByRole("button", { name: "Attach Phonepilot Keyboard" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /^iQOO, Ready, No Phonepilot Keyboard/ })).toBeInTheDocument();
    expect(screen.getByText("Setup: AI can see the screen")).toBeInTheDocument();
  });

  it("Open the phone instead closes into its conversation", async () => {
    const { sim, db } = mock("first-run");
    const { user } = renderApp("/");
    await screen.findByRole("heading", { name: "Add your first phone" });
    await user.click(within(screen.getByRole("main")).getByRole("button", { name: "Add phone" }));
    const sheet = await screen.findByRole("dialog", { name: "Add phone" });
    await waitFor(() => expect(db.phones).toHaveLength(1));
    const phoneId = db.phones[0]!.id;
    act(() => {
      sim.scan(phoneId, "android");
      sim.allowScreen(phoneId);
      sim.allowPermissions(phoneId);
    });
    await within(sheet).findByRole("button", { name: "Attach Phonepilot Keyboard" });
    await user.click(within(sheet).getByRole("button", { name: "Open iQOO" }));
    expect(path()).toBe(`/phones/${phoneId}`);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("names the phone from the sheet", async () => {
    const { calls, sim, db } = mock("first-run");
    const { user } = renderApp("/");
    await screen.findByRole("heading", { name: "Add your first phone" });
    await user.click(within(screen.getByRole("complementary", { name: "Phones" })).getByRole("button", { name: "Add phone" }));
    const sheet = await screen.findByRole("dialog", { name: "Add phone" });
    await waitFor(() => expect(db.phones).toHaveLength(1));
    const name = await within(sheet).findByRole("textbox", { name: "Name" });
    await user.clear(name);
    await user.type(name, "Work phone{Enter}");
    await waitFor(() => expect(calls.find((c) => c.method === "PATCH")?.body).toEqual({ name: "Work phone" }));
    act(() => sim.scan(db.phones[0]!.id, "ios"));
    expect(await within(sheet).findByRole("listitem", { name: "Linked to Phonepilot: done" })).toHaveTextContent("Linked as Work phone");
  });

  it("Cancel before the phone scans removes the half-added phone", async () => {
    const { calls, db } = mock("first-run");
    const { user } = renderApp("/");
    await screen.findByRole("heading", { name: "Add your first phone" });
    await user.click(within(screen.getByRole("main")).getByRole("button", { name: "Add phone" }));
    const sheet = await screen.findByRole("dialog", { name: "Add phone" });
    await waitFor(() => expect(db.phones).toHaveLength(1));
    const id = db.phones[0]!.id;
    await user.click(within(sheet).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(calls.some((c) => c.method === "DELETE" && c.path === `/api/phones/${id}`)).toBe(true));
    expect(db.phones).toHaveLength(0);
    expect(await screen.findByRole("heading", { name: "Add your first phone" })).toBeInTheDocument();
  });

  it("Cancel while the phone is still being made removes it once it exists", async () => {
    const { calls, db } = mock("first-run");
    renderApp("/");
    await screen.findByRole("heading", { name: "Add your first phone" });
    // Both clicks in one go: the sheet closes before POST /api/phones has answered.
    fireEvent.click(within(screen.getByRole("main")).getByRole("button", { name: "Add phone" }));
    fireEvent.click(within(screen.getByRole("dialog", { name: "Add phone" })).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog", { name: "Add phone" })).not.toBeInTheDocument();
    await waitFor(() => expect(calls.some((c) => c.method === "DELETE" && c.path.startsWith("/api/phones/"))).toBe(true));
    await waitFor(() => expect(db.phones).toHaveLength(0));
    expect(await screen.findByRole("heading", { name: "Add your first phone" })).toBeInTheDocument();
  });
});
