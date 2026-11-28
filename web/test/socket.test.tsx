import { HUB_CLOSE } from "@phonepilot/contracts";
import { act, screen, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { phoneSocket } from "../src/mocks/handlers";
import { parseSocketMessage, phoneSocketUrl, reconnectDelay } from "../src/ws";
import { server } from "./setup";
import { mock, renderApp } from "./util";

/** Counts the sockets the page opens for one phone from now on. */
function countConnections(phoneId: string) {
  const seen = { n: 0 };
  server.use(phoneSocket.addEventListener("connection", ({ client }) => {
    if (client.url.pathname === `/api/phones/${phoneId}/ws`) seen.n++;
  }));
  return seen;
}

describe("UI sockets", () => {
  it("one socket per phone, at /api/phones/:phoneId/ws", async () => {
    mock();
    const iqoo = countConnections("ph_iqoo");
    const iphone = countConnections("ph_iphone");
    renderApp("/phones/ph_iqoo");
    await waitFor(() => expect([iqoo.n, iphone.n]).toEqual([1, 1]));
    expect(phoneSocketUrl("ph 1", { protocol: "https:", host: "esp.example.com" } as Location)).toBe("wss://esp.example.com/api/phones/ph%201/ws");
  });

  it("4005 (the phone moved hub): reconnects at once, and the status from the new hub applies", async () => {
    const { db, sim } = mock();
    const first = countConnections("ph_iphone");
    renderApp("/phones/ph_iphone");
    await waitFor(() => expect(first.n).toBe(1));
    const opened = countConnections("ph_iphone");
    // Detached on another computer: the iPhone moves to a hub of its own.
    act(() => {
      db.phones[1]!.clickerId = null;
      db.phones[1]!.attachState = null;
      sim.dropSockets(HUB_CLOSE.moved);
    });
    // At once: well inside the first backoff step (500 ms).
    await waitFor(() => expect(opened.n).toBe(1), { timeout: 300 });
    await waitFor(() => expect(screen.getByRole("region", { name: "Composer" })).toHaveTextContent("Attach a Phonepilot Keyboard so the AI can work on this phone"));
  });

  it("backs off on other closes, never retries after 4004 (removed)", () => {
    expect(reconnectDelay(HUB_CLOSE.moved, 5)).toBe(0);
    expect(reconnectDelay(1006, 0)).toBe(500);
    expect(reconnectDelay(1006, 3)).toBe(4000);
    expect(reconnectDelay(1006, 10)).toBe(15_000);
  });

  it("4004: the phone was removed elsewhere; it leaves the sidebar without a reload", async () => {
    const { db, hubs } = mock();
    const first = countConnections("ph_iphone");
    renderApp("/phones/ph_iqoo");
    await screen.findByRole("link", { name: /^iPhone/ });
    await waitFor(() => expect(first.n).toBe(1));
    const opened = countConnections("ph_iphone");
    act(() => {
      db.phones = db.phones.filter((p) => p.id !== "ph_iphone");
      hubs.closePhone("ph_iphone", HUB_CLOSE.removed);
    });
    await waitFor(() => expect(screen.queryByRole("link", { name: /^iPhone/ })).not.toBeInTheDocument());
    await new Promise((r) => setTimeout(r, 700));
    expect(opened.n).toBe(0);
  });

  it("a phone leaving the list doesn't reopen the other phones' sockets", async () => {
    const { db, hubs } = mock();
    const iqoo = countConnections("ph_iqoo");
    renderApp("/phones/ph_iqoo");
    await screen.findByRole("link", { name: /^iPhone/ });
    await waitFor(() => expect(iqoo.n).toBe(1));
    act(() => {
      db.phones = db.phones.filter((p) => p.id !== "ph_iphone");
      hubs.closePhone("ph_iphone", HUB_CLOSE.removed);
    });
    await waitFor(() => expect(screen.queryByRole("link", { name: /^iPhone/ })).not.toBeInTheDocument());
    await new Promise((r) => setTimeout(r, 100));
    expect(iqoo.n).toBe(1);
  });

  it("ignores pong and anything that isn't a UiMessage", () => {
    expect(parseSocketMessage("pong")).toBeNull();
    expect(parseSocketMessage("{bad json")).toBeNull();
    expect(parseSocketMessage(JSON.stringify({ t: "nope" }))).toBeNull();
  });
});
