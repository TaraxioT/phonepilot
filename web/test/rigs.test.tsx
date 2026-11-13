import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { frameUrl } from "../src/api";
import { RigStatus } from "@esp-auto/contracts";
import { FIXTURE_FRAME_KEY } from "../src/mocks/db";
import { connectMockPhone, pushToRig } from "../src/mocks/handlers";
import { mock, renderApp } from "./util";

describe("rigs", () => {
  it("lists rigs with online lamps", async () => {
    mock();
    renderApp("/rigs");
    const android = await screen.findByRole("article", { name: "iQOO 11" });
    expect(within(android).getByText("Board")).toHaveAttribute("data-state", "ok");
    expect(within(android).getByText("Phone")).toHaveAttribute("data-state", "ok");
    const ios = screen.getByRole("article", { name: "iPhone 16 Pro" });
    expect(within(ios).getByText("Board")).toHaveAttribute("data-state", "off");
    expect(within(ios).getByText("Paused")).toHaveAttribute("data-state", "warn");
  });

  it("Add phone is one click: POST {}, a QR of pairingLink, and the lamp flips when the phone connects", async () => {
    const { calls, db } = mock();
    const { user } = renderApp("/rigs");
    await screen.findByRole("article", { name: "iQOO 11" });
    await user.click(screen.getByRole("button", { name: "Add phone" }));

    const card = await screen.findByRole("region", { name: "Add phone" });
    const created = calls.find((c) => c.method === "POST" && c.path === "/api/rigs");
    expect(created?.body).toEqual({});
    expect(within(card).getByRole("heading", { name: "Scan with your phone's camera" })).toBeInTheDocument();
    const link = within(card).getByLabelText("Pairing link").textContent!;
    expect(link).toMatch(/^http:\/\/localhost(:\d+)?\/pair#r=rig_\d{4}&t=pt_/);
    const qr = within(card).getByRole("img", { name: "Pairing QR code" });
    await waitFor(() => expect(qr).toHaveAttribute("data-value", link));
    const lamp = within(card).getByRole("status", { name: "Phone connection" });
    expect(lamp).toHaveAttribute("data-state", "working");
    expect(within(card).queryByRole("link", { name: "Open this phone" })).not.toBeInTheDocument();

    // The phone scans the code and the app says hello.
    const rigId = new URLSearchParams(link.split("#")[1]).get("r")!;
    connectMockPhone(db, rigId);
    await waitFor(() => expect(lamp).toHaveAttribute("data-state", "ok"));
    expect(lamp).toHaveTextContent("Phone connected");
    expect(within(card).getByRole("link", { name: "Open this phone" })).toHaveAttribute("href", `/rigs/${rigId}`);
    expect(await screen.findByRole("article", { name: "Phone 3" })).toBeInTheDocument();
  });

  it("tokens for a manual setup sit behind a disclosure, and are gone after Done", async () => {
    mock();
    const { user } = renderApp("/rigs");
    await screen.findByRole("article", { name: "iQOO 11" });
    await user.click(screen.getByRole("button", { name: "Add phone" }));
    const card = await screen.findByRole("region", { name: "Add phone" });
    await user.click(within(card).getByText("Show board/bridge token"));
    const bridgeToken = within(card).getByLabelText("Bridge token").textContent!;
    expect(bridgeToken).toMatch(/^bt_/);
    expect(within(card).getByLabelText("App link").textContent).toMatch(/^phonebridge:\/\/pair\?/);

    await user.click(within(card).getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("region", { name: "Add phone" })).not.toBeInTheDocument();
    expect(screen.queryByText(bridgeToken)).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Add phone" })).toBeInTheDocument();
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
    expect(phone()).toHaveAttribute("data-state", "ok");
    const s = db.rigs[0]!.status;
    pushToRig("rig_01", { t: "status", status: RigStatus.parse({ ...s, phone: { online: false, lastSeen: s.phone.lastSeen } }) });
    await waitFor(() => expect(phone()).toHaveAttribute("data-state", "off"));
  });
});
