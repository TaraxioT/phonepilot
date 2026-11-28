import { act, screen, waitFor, within } from "@testing-library/react";
import { http } from "msw";
import { describe, expect, it } from "vitest";
import { createMockDb } from "../src/mocks/db";
import { server } from "./setup";
import { mock, renderApp } from "./util";

/** first-run plus one linked phone with no Clicker (as the Add phone sheet leaves it). */
function linkedPhone() {
  const m = mock("first-run");
  const t = Date.now();
  m.db.phones.push({ id: "ph_new", name: "iQOO", platform: "android", createdAt: t, clickerId: null, attachState: null, lastSeen: t, online: true,
    sharing: true, scene: "home", appVer: "0.3.0", setup: { linked: { state: "done", at: t }, screen: { state: "done", at: t }, permissions: { state: "done", at: t } } });
  return m;
}

const clickerCard = () => screen.getByRole("heading", { name: "Phonepilot Keyboard" }).closest("section")!;

describe("the Clicker", () => {
  it("Attach Clicker from the computer: pick one, finish on the phone, attached", async () => {
    const { calls, sim, db } = linkedPhone();
    const { user } = renderApp("/phones/ph_new");
    const composer = await screen.findByRole("region", { name: "Composer" });
    expect(composer).toHaveTextContent("Attach a Phonepilot Keyboard so the AI can tap");
    await user.click(within(composer).getByRole("button", { name: "Attach Phonepilot Keyboard" }));

    const sheet = await screen.findByRole("dialog", { name: "Attach Phonepilot Keyboard" });
    const pick = await within(sheet).findByRole("button", { name: /Phonepilot Keyboard F429\s*Not attached/ });
    await user.click(pick);
    await waitFor(() => expect(calls.find((c) => c.path === "/api/phones/ph_new/attach")?.body).toEqual({ clickerId: "clk_f429" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Attach Phonepilot Keyboard" })).not.toBeInTheDocument());

    // Pending: the phone asks once to pair over Bluetooth. Tasks are allowed meanwhile (the Clicker serves it).
    await waitFor(() => expect(clickerCard()).toHaveTextContent("Finish on the phone: tap Pair."));
    expect(await screen.findByText("Attaching Phonepilot Keyboard F429. Finish on the phone.")).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Tell the AI what to do on iQOO" })).toBeInTheDocument();
    expect(db.phones[0]!.attachState).toBe("pending");

    act(() => sim.finishAttach("ph_new"));
    await waitFor(() => expect(clickerCard()).toHaveTextContent("Ready"));
    expect(within(clickerCard()).getByRole("button", { name: "Detach" })).toBeInTheDocument();
    expect(await screen.findByText("Phonepilot Keyboard F429 attached")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /^iQOO, Ready, Phonepilot Keyboard F429/ })).toBeInTheDocument();
  });

  it("no Clicker in the account: says how to set one up from the phone", async () => {
    const { db } = linkedPhone();
    db.clickers = [];
    const { user } = renderApp("/phones/ph_new");
    await user.click(within(await screen.findByRole("region", { name: "Composer" })).getByRole("button", { name: "Attach Phonepilot Keyboard" }));
    const sheet = await screen.findByRole("dialog", { name: "Attach Phonepilot Keyboard" });
    expect(await within(sheet).findByText("No Phonepilot Keyboard in your account yet.")).toBeInTheDocument();
    expect(sheet).toHaveTextContent("open Phonepilot on iQOO and tap Attach Phonepilot Keyboard");
  });

  it("Use it here moves the Clicker; the other phone then says where it is", async () => {
    const { posts } = mock();
    const { user } = renderApp("/phones/ph_iphone");
    const composer = await screen.findByRole("region", { name: "Composer" });
    expect(composer).toHaveTextContent("Phonepilot Keyboard on iQOO");
    await user.click(within(composer).getByRole("button", { name: "Use it here" }));
    await waitFor(() => expect(posts("/api/phones/ph_iphone/use-clicker")).toHaveLength(1));
    expect(await screen.findByRole("textbox", { name: "Tell the AI what to do on iPhone" })).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole("link", { name: /^iQOO, .*Phonepilot Keyboard on iPhone/ })).toBeInTheDocument());
    expect(await screen.findByText("Phonepilot Keyboard F429 moved to iPhone")).toBeInTheDocument();
  });

  it("Use it here says it is switching until the move lands", async () => {
    mock();
    let release!: () => void;
    const held = new Promise<void>((r) => { release = r; });
    // Hold the move until the test has seen the busy text, then let the mock answer it.
    server.use(http.post("/api/phones/:phoneId/use-clicker", async () => {
      await held;
      return undefined;
    }));
    const { user } = renderApp("/phones/ph_iphone");
    const composer = await screen.findByRole("region", { name: "Composer" });
    await user.click(within(composer).getByRole("button", { name: "Use it here" }));
    expect(await within(composer).findByRole("button", { name: "Switching to this phone…" })).toHaveAttribute("aria-busy", "true");
    release();
    expect(await screen.findByRole("textbox", { name: "Tell the AI what to do on iPhone" })).toBeInTheDocument();
  });

  it("a phone that isn't sharing its screen says how, by name", async () => {
    const { db } = linkedPhone();
    db.phones[0]!.sharing = false;
    renderApp("/phones/ph_new");
    expect(await screen.findByText("Let the AI see the screen on iQOO.")).toBeInTheDocument();
  });

  it("the Clicker card offers Use it here too", async () => {
    const { posts } = mock();
    const { user } = renderApp("/phones/ph_iphone");
    await waitFor(() => expect(clickerCard()).toHaveTextContent("Phonepilot Keyboard F429 is on iQOO"));
    await user.click(within(clickerCard()).getByRole("button", { name: "Use it here" }));
    await waitFor(() => expect(posts("/api/phones/ph_iphone/use-clicker")).toHaveLength(1));
    await waitFor(() => expect(clickerCard()).toHaveTextContent("Ready"));
  });

  it("same kind on older firmware: says to update the Clicker instead of offering Use it here", async () => {
    const db = createMockDb("two-phones");
    db.clickers[0]!.fw = "0.2.0";
    db.phones[1]!.platform = "android";
    db.phones[1]!.name = "Pixel";
    mock(db);
    renderApp("/phones/ph_iphone");
    const composer = await screen.findByRole("region", { name: "Composer" });
    await waitFor(() => expect(composer).toHaveTextContent("Update the Phonepilot Keyboard to 0.3.0 to switch between two Android phones."));
    expect(within(composer).queryByRole("button", { name: "Use it here" })).not.toBeInTheDocument();
    expect(clickerCard()).toHaveTextContent("Update the Phonepilot Keyboard to 0.3.0");
  });

  it("Detach asks first, then the phone has no Clicker", async () => {
    const { posts } = mock();
    const { user } = renderApp("/phones/ph_iqoo");
    await waitFor(() => expect(clickerCard()).toHaveTextContent("Ready"));
    await user.click(within(clickerCard()).getByRole("button", { name: "Detach" }));
    const confirm = await screen.findByRole("dialog", { name: "Detach the Phonepilot Keyboard?" });
    expect(confirm).toHaveTextContent("The AI can't tap on this phone until you attach a Phonepilot Keyboard again. The Keyboard stays paired, so that's quick.");
    await user.click(within(confirm).getByRole("button", { name: "Detach" }));
    await waitFor(() => expect(posts("/api/phones/ph_iqoo/detach")).toHaveLength(1));
    const composer = await screen.findByRole("region", { name: "Composer" });
    await waitFor(() => expect(composer).toHaveTextContent("Attach a Phonepilot Keyboard so the AI can work on this phone"));
    expect(await screen.findByText("Phonepilot Keyboard F429 detached")).toBeInTheDocument();
  });

  it("rename and remove the phone from Details", async () => {
    const { calls, db } = mock();
    const { user } = renderApp("/phones/ph_iphone");
    await user.click(await screen.findByRole("button", { name: "Details" }));
    const name = screen.getByRole("textbox", { name: "Name" });
    await user.clear(name);
    await user.type(name, "Work iPhone");
    await user.click(screen.getByRole("button", { name: "Rename" }));
    expect(await screen.findByRole("heading", { level: 1, name: "Work iPhone" })).toBeInTheDocument();
    expect(calls.find((c) => c.method === "PATCH")?.body).toEqual({ name: "Work iPhone" });

    await user.click(screen.getByRole("button", { name: "Remove phone" }));
    const confirm = await screen.findByRole("dialog", { name: "Remove Work iPhone?" });
    await user.click(within(confirm).getByRole("button", { name: "Remove phone" }));
    await waitFor(() => expect(db.phones.map((p) => p.id)).toEqual(["ph_iqoo"]));
    expect(await screen.findByRole("heading", { level: 1, name: "iQOO" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /^Work iPhone/ })).not.toBeInTheDocument();
  });
});
