import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { frameUrl } from "../src/api";
import { RigStatus } from "@esp-auto/contracts";
import { FIXTURE_FRAME_KEY } from "../src/mocks/db";
import { pushToRig } from "../src/mocks/handlers";
import { mock, renderApp } from "./util";

describe("rigs", () => {
  it("lists rigs with online badges", async () => {
    mock();
    renderApp("/rigs");
    const android = await screen.findByRole("article", { name: "iQOO 11" });
    expect(within(android).getByText("Bridge")).toHaveAttribute("data-state", "online");
    expect(within(android).getByText("Phone")).toHaveAttribute("data-state", "online");
    const ios = screen.getByRole("article", { name: "iPhone 16 Pro" });
    expect(within(ios).getByText("Bridge")).toHaveAttribute("data-state", "offline");
    expect(within(ios).getByText("Paused")).toBeInTheDocument();
  });

  it("add rig shows tokens and a QR of phonePairingUri exactly once", async () => {
    const { calls } = mock();
    const { user } = renderApp("/rigs");
    await screen.findByRole("article", { name: "iQOO 11" });
    await user.click(screen.getByRole("button", { name: "Add phone" }));
    await user.type(screen.getByLabelText("Name"), "Pixel test");
    await user.click(screen.getByLabelText("Android"));
    await user.click(screen.getByRole("button", { name: "Create rig" }));

    const reveal = await screen.findByRole("region", { name: "New rig tokens" });
    const created = calls.find((c) => c.method === "POST" && c.path === "/api/rigs");
    expect(created?.body).toEqual({ name: "Pixel test", platform: "android" });
    const bridgeToken = within(reveal).getByLabelText("Bridge token").textContent!;
    expect(bridgeToken).toMatch(/^bt_/);
    const qr = within(reveal).getByRole("img", { name: "Phone pairing QR code" });
    const uri = within(reveal).getByLabelText("Phone pairing link").textContent!;
    expect(uri).toMatch(/^phonebridge:\/\/pair\?/);
    await waitFor(() => expect(qr).toHaveAttribute("data-value", uri));

    await user.click(within(reveal).getByRole("button", { name: "I saved these" }));
    expect(screen.queryByRole("region", { name: "New rig tokens" })).not.toBeInTheDocument();
    expect(screen.queryByText(bridgeToken)).not.toBeInTheDocument();
    expect(await screen.findByRole("article", { name: "Pixel test" })).toBeInTheDocument();
    expect(screen.queryByText(/^bt_/)).not.toBeInTheDocument();
  });

  it("Stop button posts /stop and shows paused", async () => {
    const { posts } = mock();
    const { user } = renderApp("/rigs/rig_01");
    await screen.findByRole("heading", { name: "iQOO 11" });
    // The stop button sits under a cover: one click lifts it, the second stops.
    await user.click(screen.getByRole("button", { name: "Lift cover to stop" }));
    expect(posts("/api/rigs/rig_01/stop")).toHaveLength(0);
    await user.click(screen.getByRole("button", { name: "Stop rig" }));
    await waitFor(() => expect(posts("/api/rigs/rig_01/stop")).toHaveLength(1));
    expect(await screen.findByRole("status", { name: "Rig state" })).toHaveTextContent("Paused");
    expect(screen.getByRole("button", { name: "Resume" })).toBeInTheDocument();
  });

  it("snapshot button renders returned frame", async () => {
    const { posts } = mock();
    const { user } = renderApp("/rigs/rig_01");
    await screen.findByRole("heading", { name: "iQOO 11" });
    await user.click(screen.getByRole("button", { name: "Take snapshot" }));
    const img = await screen.findByRole("img", { name: /Phone screen/ });
    expect(img).toHaveAttribute("src", frameUrl(FIXTURE_FRAME_KEY));
    expect(posts("/api/rigs/rig_01/snapshot")).toHaveLength(1);
  });

  it("shows the ApiError code when a call fails", async () => {
    mock();
    const { user } = renderApp("/rigs/rig_02");
    await screen.findByRole("heading", { name: "iPhone 16 Pro" });
    await user.click(screen.getByRole("button", { name: "Take snapshot" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("phone_offline");
  });

  it("rig socket pushes live status", async () => {
    const { db } = mock();
    renderApp("/rigs/rig_01");
    await screen.findByRole("heading", { name: "iQOO 11" });
    await screen.findByText("Live");
    const phone = () => within(screen.getByRole("region", { name: "Status" })).getByText("Phone");
    expect(phone()).toHaveAttribute("data-state", "online");
    const s = db.rigs[0]!.status;
    pushToRig("rig_01", { t: "status", status: RigStatus.parse({ ...s, phone: { online: false, lastSeen: s.phone.lastSeen } }) });
    await waitFor(() => expect(phone()).toHaveAttribute("data-state", "offline"));
  });
});
