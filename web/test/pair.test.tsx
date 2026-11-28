import { screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { appPairingUri, deviceKind, parsePairingHash } from "../src/routes/Pair";
import { mock, renderApp } from "./util";

const ANDROID_UA = "Mozilla/5.0 (Linux; Android 15; V2243A) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Mobile Safari/537.36";
const IPHONE_UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Mobile/15E148 Safari/604.1";

afterEach(() => vi.restoreAllMocks());

describe("/pair", () => {
  it("parses the new p= form and the old r= form", () => {
    expect(parsePairingHash("#p=ph_01&t=tok")).toEqual({ phoneId: "ph_01", token: "tok" });
    expect(parsePairingHash("#r=rig_0003&t=pt_abc")).toEqual({ rigId: "rig_0003", token: "pt_abc" });
    expect(parsePairingHash("#p=ph_01&r=rig_01&t=tok")).toEqual({ phoneId: "ph_01", token: "tok" });
    expect(parsePairingHash("#t=pt_abc")).toBeNull();
    expect(parsePairingHash("#p=ph_01")).toBeNull();
    expect(parsePairingHash("")).toBeNull();
  });

  it("builds phonebridge://pair?u=&p=&t= (r= for an old link)", () => {
    expect(appPairingUri("https://esp.example.com", { phoneId: "ph_01", token: "a+b" }))
      .toBe("phonebridge://pair?u=https%3A%2F%2Fesp.example.com&p=ph_01&t=a%2Bb");
    expect(appPairingUri("https://esp.example.com", { rigId: "rig_03", token: "x" }))
      .toBe("phonebridge://pair?u=https%3A%2F%2Fesp.example.com&r=rig_03&t=x");
  });

  it("tells iPhones, Android phones and computers apart", () => {
    expect(deviceKind({ userAgent: IPHONE_UA, maxTouchPoints: 5 })).toBe("iphone");
    expect(deviceKind({ userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)", maxTouchPoints: 5 })).toBe("iphone");
    expect(deviceKind({ userAgent: ANDROID_UA, maxTouchPoints: 5 })).toBe("android");
    expect(deviceKind({ userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)", maxTouchPoints: 0 })).toBe("computer");
  });

  it("iPhone: Open in PhoneBridge with the custom scheme, and no API calls", async () => {
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue(IPHONE_UA);
    const { calls } = mock();
    renderApp("/pair#p=ph_0101&t=secret");
    expect(screen.getByRole("heading", { name: "Link this iPhone to Phonepilot" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Open in Phonepilot" })).toHaveAttribute("href",
      `phonebridge://pair?u=${encodeURIComponent(location.origin)}&p=ph_0101&t=secret`);
    expect(screen.queryByRole("navigation", { name: "Your phones" })).not.toBeInTheDocument();
    await new Promise((r) => setTimeout(r, 50));
    expect(calls).toHaveLength(0);
  });

  it("iPhone with an old r= link still opens PhoneBridge", () => {
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue(IPHONE_UA);
    mock();
    renderApp("/pair#r=rig_0003&t=secret");
    expect(screen.getByRole("link", { name: "Open in Phonepilot" })).toHaveAttribute("href",
      `phonebridge://pair?u=${encodeURIComponent(location.origin)}&r=rig_0003&t=secret`);
  });

  it("Android: landing here means PhoneBridge isn't installed, so it says how to get it", () => {
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue(ANDROID_UA);
    mock();
    renderApp("/pair#p=ph_0101&t=secret");
    expect(screen.getByRole("heading", { name: "Get the Phonepilot app first" })).toBeInTheDocument();
    expect(screen.getByText("Ask whoever set up Phonepilot for the Phonepilot app.")).toBeInTheDocument();
  });

  it("a computer: a code of the same link for the phone's camera", async () => {
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Mozilla/5.0 (Windows NT 10.0; Win64; x64)");
    const { calls } = mock();
    renderApp("/pair#p=ph_0101&t=secret");
    expect(screen.getByRole("heading", { name: "Open this link on the phone" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Open in Phonepilot" })).not.toBeInTheDocument();
    const qr = await screen.findByRole("img", { name: "Code for the phone's camera" });
    await vi.waitFor(() => expect(qr).toHaveAttribute("data-value", `${location.origin}/pair#p=ph_0101&t=secret`));
    expect(calls).toHaveLength(0);
  });

  it("an incomplete link says how to get a new one", () => {
    mock();
    renderApp("/pair");
    expect(screen.getByRole("heading", { name: "This link is incomplete" })).toBeInTheDocument();
  });
});
