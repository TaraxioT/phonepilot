import { screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { appPairingUri, isPhoneBrowser, parsePairingHash } from "../src/routes/Pair";
import { mock, renderApp } from "./util";

const ANDROID_UA = "Mozilla/5.0 (Linux; Android 15; V2243A) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Mobile Safari/537.36";

afterEach(() => vi.restoreAllMocks());

describe("/pair", () => {
  it("parses r and t from the fragment", () => {
    expect(parsePairingHash("#r=rig_0003&t=pt_abc")).toEqual({ rigId: "rig_0003", token: "pt_abc" });
    expect(parsePairingHash("#t=pt_abc")).toBeNull();
    expect(parsePairingHash("")).toBeNull();
  });

  it("builds the custom-scheme fallback with the page's own origin", () => {
    expect(appPairingUri("https://esp.example.com", { rigId: "rig_0003", token: "pt_a+b" }))
      .toBe("phonebridge://pair?u=https%3A%2F%2Fesp.example.com&r=rig_0003&t=pt_a%2Bb");
  });

  it("tells phones from computers", () => {
    expect(isPhoneBrowser({ userAgent: ANDROID_UA, maxTouchPoints: 5 })).toBe(true);
    expect(isPhoneBrowser({ userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)", maxTouchPoints: 5 })).toBe(true);
    expect(isPhoneBrowser({ userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)", maxTouchPoints: 0 })).toBe(false);
  });

  it("on a phone: Open in PhoneBridge with the custom scheme, the install note, and no API calls", async () => {
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue(ANDROID_UA);
    const { calls } = mock();
    renderApp("/pair#r=rig_0003&t=pt_secret");
    expect(screen.getByRole("heading", { name: "Pair this phone with esp-auto" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Open in PhoneBridge" })).toHaveAttribute("href",
      `phonebridge://pair?u=${encodeURIComponent(location.origin)}&r=rig_0003&t=pt_secret`);
    expect(screen.getByText(/Ask the person who set up esp-auto for the PhoneBridge app/)).toBeInTheDocument();
    // Public page: no Shell nav, nothing fetched.
    expect(screen.queryByRole("navigation", { name: "Main" })).not.toBeInTheDocument();
    await new Promise((r) => setTimeout(r, 50));
    expect(calls).toHaveLength(0);
  });

  it("on a computer: open this link on the phone, with a QR of the same link", async () => {
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Mozilla/5.0 (Windows NT 10.0; Win64; x64)");
    const { calls } = mock();
    renderApp("/pair#r=rig_0003&t=pt_secret");
    expect(screen.getByRole("heading", { name: "Open this link on the phone" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Open in PhoneBridge" })).not.toBeInTheDocument();
    expect(screen.getByLabelText("Pairing link")).toHaveTextContent(`${location.origin}/pair#r=rig_0003&t=pt_secret`);
    expect(await screen.findByRole("img", { name: "Pairing link QR code" })).toBeInTheDocument();
    expect(calls).toHaveLength(0);
  });

  it("an incomplete link says how to get a new one", () => {
    mock();
    renderApp("/pair");
    expect(screen.getByRole("heading", { name: "This pairing link is incomplete" })).toBeInTheDocument();
  });
});
