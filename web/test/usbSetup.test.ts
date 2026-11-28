// The USB setup flow with a fake Clicker and a fake Phonepilot server: which steps run, in what order, and what each failure says.
import type { ClickerSummary, PhoneSummary, SerialSetupStatus, WebSetupProgressRequest, WifiNetwork } from "@phonepilot/contracts";
import statusV036 from "@phonepilot/contracts/fixtures/SerialSetupStatus.v036.json";
import statusV037 from "@phonepilot/contracts/fixtures/SerialSetupStatus.v037.json";
import { describe, expect, it, vi } from "vitest";
import { FirmwareError, type FlashProgress, type UsbFirmware } from "../src/flash";
import { type SetupCmd, type SetupLink, SerialLinkError, UsbCancelled } from "../src/serial";
import { canJoin, clickerNameFrom, explainWifi, tidyNetworks, type UsbDeps, UsbSetup, type UsbStage, WORDS } from "../src/usbSetup";

const ORIGIN = "https://esp.example";
const T = { helloEveryMs: 5, helloMs: 60, scanMs: 60, wifiJoinMs: 80, onlineMs: 80, serverSeesMs: 80, pollMs: 5, settleMs: 80, sendServerMs: 80, latestMs: 80 };
const NETS: WifiNetwork[] = [{ ssid: "Cafe", rssi: -70, secure: false }, { ssid: "Home", rssi: -48, secure: true }, { ssid: "Home", rssi: -60, secure: true }];

/** A scriptable Clicker: `on` answers each command (emit statuses, refuse); statuses go out like the real link's. */
class FakeLink implements SetupLink {
  status: SerialSetupStatus | null = null;
  statusSeq = 0;
  sent: SetupCmd[] = [];
  closed = false;
  silent = false;
  private st: SerialSetupStatus;
  private fns = new Set<(s: SerialSetupStatus, seq: number) => void>();
  private lostFns = new Set<() => void>();
  on: (cmd: SetupCmd, link: FakeLink) => void = () => undefined;
  constructor(initial: Partial<SerialSetupStatus> = {}) {
    this.st = { fw: "0.3.4", mode: "touch", wifi: "unset", server: "unset", bleConnected: false, name: "Clicker-F429", ...initial };
  }
  emit(patch: Partial<SerialSetupStatus>) {
    this.st = { ...this.st, ...patch };
    this.status = this.st;
    this.statusSeq += 1;
    for (const f of [...this.fns]) f(this.st, this.statusSeq);
  }
  post(cmd: SetupCmd) {
    void this.send(cmd).catch(() => undefined);
  }
  async send(cmd: SetupCmd) {
    if (this.closed) throw new SerialLinkError("lost");
    this.sent.push(cmd);
    if (this.silent) throw new SerialLinkError("timeout");
    if (cmd.op === "status") setTimeout(() => this.emit({}), 1);
    this.on(cmd, this);
  }
  onStatus(fn: (s: SerialSetupStatus, seq: number) => void) {
    this.fns.add(fn);
    return () => void this.fns.delete(fn);
  }
  async scanWifi() {
    this.sent.push({ op: "scan_wifi" });
    return NETS;
  }
  onLost(fn: () => void) {
    this.lostFns.add(fn);
    return () => void this.lostFns.delete(fn);
  }
  pull() {
    this.closed = true;
    for (const f of [...this.lostFns]) f();
  }
  async close() {
    this.closed = true;
  }
  ops() {
    return this.sent.map((c) => c.op).filter((o) => o !== "status");
  }
}

function clicker(id: string, online = false): ClickerSummary {
  return { id, name: "Clicker F429", online, lastSeen: null, fw: "0.3.4", mode: "touch", bleConnected: false, activePhoneId: null, phoneIds: [],
    features: { claim: true, selectPhone: true, screen: true } } as unknown as ClickerSummary;
}

function phone(clickerId: string | null, online = false): PhoneSummary {
  return { id: "ph_1", name: "iQOO", platform: "android", createdAt: 0, online: true, lastSeen: 0, hubId: "x", setup: {}, onboarding: false,
    clicker: clickerId ? { state: "pending", id: clickerId, name: "Clicker F429", online, connected: false } : { state: "none", online: false, connected: false },
    activeRunId: null, paused: false, lastActivity: null } as unknown as PhoneSummary;
}

/** A fake Phonepilot server: the account's Clickers, the phone, and every call. */
function fakeApi(opts: { clickers?: ClickerSummary[]; phone?: PhoneSummary; serverSees?: boolean } = {}) {
  const state = { phone: opts.phone ?? phone(null), clickers: opts.clickers ?? [], tokens: 0, serverSees: opts.serverSees ?? true };
  const progress: WebSetupProgressRequest[] = [];
  const calls: string[] = [];
  const api = {
    clickers: vi.fn(async () => (calls.push("clickers"), { clickers: state.clickers })),
    attach: vi.fn(async (_p: string, clickerId: string) => {
      calls.push(`attach ${clickerId}`);
      state.phone = phone(clickerId, state.phone.clicker.online);
      return state.phone;
    }),
    newClicker: vi.fn(async () => {
      calls.push("newClicker");
      state.phone = phone("clk_new");
      return { clickerId: "clk_new", bridgeToken: "KEY-NEW", origin: ORIGIN };
    }),
    bridgeToken: vi.fn(async () => (calls.push("bridgeToken"), { bridgeToken: `KEY-${++state.tokens}` })),
    setupProgress: vi.fn(async (_p: string, b: WebSetupProgressRequest) => void progress.push(b)),
    phone: vi.fn(async () => {
      const p = state.phone;
      return state.serverSees && p.clicker.id ? { ...p, clicker: { ...p.clicker, online: true } } : p;
    }),
  };
  return { api, state, progress, calls };
}

/** The Clicker side of a normal setup: Wi-Fi joins with `goodPassword`, the server takes `goodKey`. */
function behave(link: FakeLink, o: { goodPassword?: string; goodKeys?: string[] } = {}) {
  link.on = (cmd, l) => {
    if (cmd.op === "set_wifi") {
      setTimeout(() => l.emit({ wifi: "connecting", ssid: cmd.ssid }), 1);
      setTimeout(() => l.emit(cmd.password === (o.goodPassword ?? "password1")
        ? { wifi: "connected", ssid: cmd.ssid, err: undefined } : { wifi: "failed", err: "wrong_password" }), 3);
    }
    if (cmd.op === "set_server") {
      setTimeout(() => l.emit({ server: "connecting", rigId: cmd.rigId }), 1);
      setTimeout(() => l.emit((o.goodKeys ?? [cmd.bridgeToken]).includes(cmd.bridgeToken) ? { server: "online" } : { server: "auth_failed", err: "auth" }), 3);
    }
  };
}

function setup(link: FakeLink | (() => Promise<SetupLink>), api: ReturnType<typeof fakeApi>["api"], extra: Partial<UsbDeps> = {}) {
  const s = new UsbSetup({ phoneId: "ph_1", api, open: typeof link === "function" ? link : async () => link, origin: ORIGIN, timing: T, ...extra });
  const stages: UsbStage["k"][] = [];
  s.subscribe(() => {
    const k = s.get().stage.k;
    if (stages.at(-1) !== k) stages.push(k);
  });
  const until = (k: UsbStage["k"]) => vi.waitFor(() => expect(s.get().stage.k).toBe(k), { timeout: 2_000, interval: 2 });
  return { s, stages, until };
}

describe("setting up a Clicker over USB", () => {
  it("brand-new: Wi-Fi first, then the Clicker is made, set up and online; then the phone step turns pairing mode on", async () => {
    const link = new FakeLink();
    behave(link);
    const f = fakeApi();
    const { s, until } = setup(link, f.api);
    void s.start();
    await until("wifi");
    expect(s.get().name).toBe("Phonepilot Keyboard F429");
    // Nothing is made in the account before the Clicker is on Wi-Fi.
    expect(f.api.newClicker).not.toHaveBeenCalled();
    const ask = s.get().stage as Extract<UsbStage, { k: "wifi" }>;
    await vi.waitFor(() => expect((s.get().stage as typeof ask).ask.networks).toEqual([NETS[1], NETS[0]]));
    s.joinWifi("Home", "password1");
    await until("phone");
    expect(f.calls).toEqual(["clickers", "newClicker"]);
    expect(link.sent.find((c) => c.op === "set_server")).toEqual({ op: "set_server", origin: ORIGIN, rigId: "clk_new", bridgeToken: "KEY-NEW" });
    await vi.waitFor(() => expect(link.ops()).toEqual(["scan_wifi", "set_wifi", "set_server", "pair"]));
    expect(f.progress).toEqual([
      { step: "clicker_wifi", state: "active" }, { step: "clicker_wifi", state: "active" }, { step: "clicker_wifi", state: "done", detail: "Home" },
      { step: "clicker_online", state: "active" }, { step: "clicker_online", state: "done" },
    ]);
    await vi.waitFor(() => expect(s.get().pairing).toBe(true));
    expect(s.get().clickerId).toBe("clk_new");
    // Neither the password nor the key ever reaches what the page renders.
    expect(JSON.stringify(s.get())).not.toMatch(/password1|KEY-/);
    await s.close();
    expect(link.closed).toBe(true);
  });

  it("a Clicker of this account that is online: no Wi-Fi, no new key, just attach and the phone step", async () => {
    const link = new FakeLink({ rigId: "clk_1", wifi: "connected", ssid: "Home", server: "online" });
    const f = fakeApi({ clickers: [clicker("clk_1", true)] });
    const { s, until } = setup(link, f.api);
    void s.start();
    await until("phone");
    expect(f.calls).toEqual(["clickers", "attach clk_1"]);
    await vi.waitFor(() => expect(link.ops()).toEqual(["pair"]));
    expect(f.progress).toEqual([{ step: "clicker_wifi", state: "skipped" }, { step: "clicker_online", state: "done" }]);
  });

  it("a known Clicker already attached to this phone and online: not attached again", async () => {
    const link = new FakeLink({ rigId: "clk_1", wifi: "connected", server: "online" });
    const f = fakeApi({ clickers: [clicker("clk_1", true)], phone: phone("clk_1", true) });
    const { s, until } = setup(link, f.api);
    void s.start();
    await until("phone");
    expect(f.calls).toEqual(["clickers"]);
  });

  it("a known Clicker that is offline but on Wi-Fi gets a fresh key and comes online", async () => {
    const link = new FakeLink({ rigId: "clk_1", wifi: "connected", ssid: "Home", server: "unreachable", err: "dns" });
    behave(link);
    const f = fakeApi({ clickers: [clicker("clk_1")], phone: phone("clk_1") });
    const { s, until } = setup(link, f.api);
    void s.start();
    await until("phone");
    expect(f.calls).toEqual(["clickers", "bridgeToken"]);
    expect(link.ops()).toEqual(["set_server", "pair"]);
    expect(link.sent.find((c) => c.op === "set_server")).toEqual({ op: "set_server", origin: ORIGIN, rigId: "clk_1", bridgeToken: "KEY-1" });
    expect(f.progress[0]).toEqual({ step: "clicker_wifi", state: "done", detail: "Home" });
  });

  it("a known Clicker that has just started is still joining its Wi-Fi: wait for it, no Wi-Fi question, no new key", async () => {
    // Plugging the Clicker in starts it: the first status is "connecting" on both counts.
    const link = new FakeLink({ rigId: "clk_1", wifi: "connecting", ssid: "Home", server: "connecting" });
    const f = fakeApi({ clickers: [clicker("clk_1")], phone: phone("clk_1") });
    const { s, stages, until } = setup(link, f.api);
    void s.start();
    await vi.waitFor(() => expect(s.get().stage).toEqual({ k: "working", line: "The Phonepilot Keyboard is starting…" }));
    link.emit({ wifi: "connected" });
    await new Promise((r) => setTimeout(r, 10));
    expect(s.get().stage).toEqual({ k: "working", line: "The Phonepilot Keyboard is starting…" }); // on Wi-Fi, still reaching Phonepilot
    link.emit({ server: "online" });
    await until("phone");
    expect(stages).not.toContain("wifi");
    expect(f.calls).toEqual(["clickers"]);
    expect(link.ops()).toEqual(["pair"]);
    expect(f.progress).toEqual([{ step: "clicker_wifi", state: "skipped" }, { step: "clicker_online", state: "done" }]);
  });

  it("a starting Clicker whose saved Wi-Fi fails is asked for Wi-Fi, then keeps its key if Phonepilot takes it", async () => {
    const link = new FakeLink({ rigId: "clk_1", wifi: "connecting", ssid: "Old", server: "connecting" });
    link.on = (cmd, l) => {
      if (cmd.op === "set_wifi") {
        setTimeout(() => l.emit({ wifi: "connected", ssid: cmd.ssid, server: "connecting" }), 1);
        setTimeout(() => l.emit({ server: "online" }), 4);
      }
    };
    const f = fakeApi({ clickers: [clicker("clk_1")], phone: phone("clk_1") });
    const { s, until } = setup(link, f.api);
    void s.start();
    await vi.waitFor(() => expect(s.get().stage.k).toBe("working"));
    link.emit({ wifi: "failed", err: "no_ap" });
    await until("wifi");
    await vi.waitFor(() => expect((s.get().stage as Extract<UsbStage, { k: "wifi" }>).ask.networks).not.toBeNull());
    s.joinWifi("Home", "password1");
    await until("phone");
    expect(f.api.bridgeToken).not.toHaveBeenCalled();
    expect(link.ops()).toEqual(["scan_wifi", "set_wifi", "pair"]);
  });

  it("a wrong password says so and asks again; the right one carries on", async () => {
    const link = new FakeLink();
    behave(link);
    const f = fakeApi();
    const { s, until } = setup(link, f.api);
    void s.start();
    await until("wifi");
    await vi.waitFor(() => expect((s.get().stage as Extract<UsbStage, { k: "wifi" }>).ask.networks).not.toBeNull());
    s.joinWifi("Home", "nope-nope");
    await vi.waitFor(() => expect((s.get().stage as Extract<UsbStage, { k: "wifi" }>).ask.error).toBe("Wrong Wi-Fi password. Check it and try again."));
    expect(f.progress).toContainEqual({ step: "clicker_wifi", state: "failed", detail: "Wrong Wi-Fi password. Check it and try again." });
    expect(f.api.newClicker).not.toHaveBeenCalled();
    s.joinWifi("Home", "password1");
    await until("phone");
    expect(f.api.newClicker).toHaveBeenCalledTimes(1);
  });

  it("no answer to set_wifi in time says how long it waited and what to check", async () => {
    const link = new FakeLink();
    const f = fakeApi();
    const { s, until } = setup(link, f.api);
    void s.start();
    await until("wifi");
    await vi.waitFor(() => expect((s.get().stage as Extract<UsbStage, { k: "wifi" }>).ask.networks).not.toBeNull());
    s.joinWifi("Cafe", "");
    await vi.waitFor(() => expect((s.get().stage as Extract<UsbStage, { k: "wifi" }>).ask.error).toBe(
      "The Phonepilot Keyboard didn't join in 0 seconds. Check the password, and that the network is 2.4 GHz."));
    expect(link.sent.find((c) => c.op === "set_wifi")).toEqual({ op: "set_wifi", ssid: "Cafe", password: "" });
  });

  it("auth_failed: the key is rotated once and sent again", async () => {
    const link = new FakeLink({ wifi: "connected", ssid: "Home" });
    behave(link, { goodKeys: ["KEY-1"] });
    const f = fakeApi();
    const { s, until } = setup(link, f.api);
    void s.start();
    await until("phone");
    expect(f.calls).toEqual(["clickers", "newClicker", "bridgeToken"]);
    expect(link.sent.filter((c) => c.op === "set_server").map((c) => (c as { bridgeToken: string }).bridgeToken)).toEqual(["KEY-NEW", "KEY-1"]);
  });

  it("auth_failed twice: says Phonepilot didn't accept the Clicker, and Try again starts from the status", async () => {
    const link = new FakeLink({ wifi: "connected", ssid: "Home" });
    behave(link, { goodKeys: [] });
    const f = fakeApi();
    const { s, until } = setup(link, f.api);
    void s.start();
    await until("failed");
    expect(s.get().stage).toEqual({ k: "failed", message: "Phonepilot didn't accept the Phonepilot Keyboard. Try again." });
    expect(f.progress.at(-1)).toEqual({ step: "clicker_online", state: "failed", detail: "Phonepilot didn't accept the Phonepilot Keyboard. Try again." });
    behave(link, { goodKeys: ["KEY-2"] });
    link.emit({ rigId: undefined, server: "unset" });
    void s.retry();
    await until("phone");
  });

  it("online, but Phonepilot never sees it: says so", async () => {
    const link = new FakeLink({ wifi: "connected" });
    behave(link);
    const f = fakeApi({ serverSees: false });
    const { s, until } = setup(link, f.api);
    void s.start();
    await until("failed");
    expect(s.get().stage).toEqual({ k: "failed", message: "The Phonepilot Keyboard is online, but Phonepilot doesn't see it yet. Try again." });
  });

  it("old firmware answers nothing: the update message, and the port is let go", async () => {
    const link = new FakeLink();
    link.silent = true;
    const f = fakeApi();
    const { s, until } = setup(link, f.api);
    void s.start();
    await until("no_answer");
    expect(link.sent.filter((c) => c.op === "status").length).toBeGreaterThan(3);
    expect(link.closed).toBe(true);
    expect(f.api.clickers).not.toHaveBeenCalled();
  });

  it("the cable pulled mid-way: lost, nothing more happens, and Connect again starts over", async () => {
    const link = new FakeLink();
    behave(link);
    const f = fakeApi();
    let opens = 0;
    const second = new FakeLink({ wifi: "connected" });
    behave(second);
    const { s, until } = setup(async () => (++opens === 1 ? link : second), f.api);
    void s.start();
    await until("wifi");
    link.pull();
    await until("lost");
    s.joinWifi("Home", "password1");
    await new Promise((r) => setTimeout(r, 20));
    expect(s.get().stage.k).toBe("lost");
    expect(f.api.newClicker).not.toHaveBeenCalled();
    void s.start();
    await until("phone");
    expect(opens).toBe(2);
    expect(f.api.newClicker).toHaveBeenCalledTimes(1);
  });

  it("closing the browser's port list goes back to the start; a port that won't open says so", async () => {
    const f = fakeApi();
    const a = setup(async () => { throw new UsbCancelled(); }, f.api);
    await a.s.start();
    expect(a.s.get().stage).toEqual({ k: "idle" });
    const b = setup(async () => { throw new DOMException("Failed to open serial port.", "NetworkError"); }, f.api);
    await b.s.start();
    expect(b.s.get().stage).toEqual({ k: "failed", message: "Couldn't connect to the Phonepilot Keyboard over USB. Close other tabs or apps that use it, then try again." });
  });

  it("a busy Clicker (a task on it) says so in the phone's words", async () => {
    const link = new FakeLink({ rigId: "clk_1", server: "online" });
    const f = fakeApi({ clickers: [clicker("clk_1", true)] });
    const { ApiRequestError } = await import("../src/api");
    f.api.attach.mockRejectedValueOnce(new ApiRequestError(409, "busy", "A task is using this Phonepilot Keyboard. Stop it or wait for it to finish."));
    const { s, until } = setup(link, f.api);
    void s.start();
    await until("failed");
    expect(s.get().stage).toEqual({ k: "failed", message: "A task is using this Phonepilot Keyboard. Stop it or wait for it to finish." });
  });
});

describe("Wi-Fi words and rules (the phone's own)", () => {
  it("explains each firmware reason", () => {
    expect(explainWifi("wrong_password")).toBe("Wrong Wi-Fi password. Check it and try again.");
    expect(explainWifi("no_ap")).toBe("The Phonepilot Keyboard can't find that network. Keep it in range, and use a 2.4 GHz network.");
    expect(explainWifi("assoc_failed")).toBe("The network refused the Phonepilot Keyboard. Check the password, and that the network is 2.4 GHz with WPA2.");
    expect(explainWifi(undefined)).toBe("The Phonepilot Keyboard couldn't join. Check the password and try again.");
    expect(explainWifi("wifi_202")).toBe("The Phonepilot Keyboard couldn't join (Wi-Fi error 202). Check the password and try again.");
    expect(explainWifi("weird_thing")).toBe("The Phonepilot Keyboard couldn't join: weird thing. Try again.");
  });
  it("lists strongest first, once per name", () => {
    expect(tidyNetworks(NETS).map((n) => `${n.ssid} ${n.rssi}`)).toEqual(["Home -48", "Cafe -70"]);
  });
  it("Join needs 8+ characters on a secure network, none on an open one", () => {
    expect(canJoin("Home", "short", true, false)).toBe(false);
    expect(canJoin("Home", "longenough", true, false)).toBe(true);
    expect(canJoin("Cafe", "", false, false)).toBe(true);
    expect(canJoin("Typed", "", true, true)).toBe(true);
    expect(canJoin("", "longenough", true, false)).toBe(false);
  });
  it("names the Clicker the way the server does, whatever name its firmware gives", () => {
    expect(clickerNameFrom(statusV037.name)).toBe("Phonepilot Keyboard F429"); // fw ≥ 0.3.7: "Phonepilot Keyboard F429"
    expect(clickerNameFrom(statusV036.name)).toBe("Phonepilot Keyboard F429"); // fw 0.3.6: "Tappet Keyboard F429"
    expect(clickerNameFrom("Tappet Keyboard f429-A")).toBe("Phonepilot Keyboard F429");
    expect(clickerNameFrom("Phonepilot Keyboard f429-A")).toBe("Phonepilot Keyboard F429");
    expect(clickerNameFrom("Clicker-f429")).toBe("Phonepilot Keyboard F429"); // fw 0.3.0–0.3.5
    expect(clickerNameFrom("PhoneBridge-F429-T")).toBe("Phonepilot Keyboard F429");
    expect(clickerNameFrom("Phonepilot Keyboard")).toBe("Phonepilot Keyboard");
    expect(clickerNameFrom("Desk")).toBe("Desk");
    expect(clickerNameFrom(undefined)).toBeNull();
  });
});

/** The hub's firmware and an installer that does nothing but report progress; `reopen` gives the restarted Keyboard. */
function fakeFirmware(o: { latest?: string | null; fail?: Error; reopen?: () => Promise<SetupLink>; onInstall?: () => void } = {}) {
  const log: string[] = [];
  const seen: FlashProgress[] = [];
  const fw: UsbFirmware = {
    latest: vi.fn(async () => (o.latest === null ? null : { version: o.latest ?? "0.3.7" })),
    pick: vi.fn(async () => undefined),
    install: vi.fn(async (onProgress: (p: FlashProgress) => void) => {
      log.push("install");
      o.onInstall?.();
      for (const p of [{ phase: "connecting", pct: 0 }, { phase: "writing", pct: 0 }, { phase: "writing", pct: 50 }] as FlashProgress[]) {
        seen.push(p);
        onProgress(p);
      }
      await new Promise((r) => setTimeout(r, 5));
      if (o.fail) throw o.fail;
      onProgress({ phase: "writing", pct: 99 });
    }),
    reopen: vi.fn(async () => {
      log.push("reopen");
      if (!o.reopen) throw new Error("never came back");
      return o.reopen();
    }),
  };
  return { fw, log, seen };
}

describe("updating the firmware over USB", () => {
  it("older firmware: offers the update; Update now closes the link, installs, reopens and carries on with the walk", async () => {
    const link = new FakeLink({ fw: "0.3.4" });
    behave(link);
    const after = new FakeLink({ fw: "0.3.7", name: "Phonepilot Keyboard F429", wifi: "connected", ssid: "Home" });
    behave(after);
    let closedAtInstall: boolean | null = null;
    const firmware = fakeFirmware({ reopen: async () => after, onInstall: () => (closedAtInstall = link.closed) });
    const f = fakeApi();
    const { s, stages, until } = setup(link, f.api, { firmware: firmware.fw });
    void s.start();
    await until("update_offer");
    expect(s.get().stage).toEqual({ k: "update_offer", from: "0.3.4", to: "0.3.7" });
    expect(s.get().name).toBe("Phonepilot Keyboard F429");
    expect(link.closed).toBe(false);
    expect(f.api.clickers).not.toHaveBeenCalled();
    const pcts: number[] = [];
    s.subscribe(() => {
      const st = s.get().stage;
      if (st.k === "flashing") pcts.push(st.pct);
    });

    s.acceptUpdate();
    await until("phone");
    expect(closedAtInstall).toBe(true);
    expect(firmware.log).toEqual(["install", "reopen"]);
    expect(pcts).toContain(50);
    expect(pcts.at(-1)).toBe(100);
    // After the restart: hello on the new link, no second offer, the walk as usual (Wi-Fi kept, so straight online).
    expect(stages).toEqual(["choosing", "connecting", "update_offer", "flashing", "connecting", "working", "phone"]);
    expect(after.sent.some((c) => c.op === "status")).toBe(true);
    expect(after.ops()).toEqual(["set_server", "pair"]);
    expect(link.ops()).toEqual([]);
    await s.close();
    expect(after.closed).toBe(true);
  });

  it("Not now carries on with the firmware it has, on the same link", async () => {
    const link = new FakeLink({ fw: "0.3.6" });
    behave(link);
    const firmware = fakeFirmware();
    const f = fakeApi();
    const { s, until } = setup(link, f.api, { firmware: firmware.fw });
    void s.start();
    await until("update_offer");
    s.declineUpdate();
    await until("wifi");
    expect(firmware.fw.install).not.toHaveBeenCalled();
    expect(link.closed).toBe(false);
  });

  it("the same or newer firmware, or no firmware on the hub: no offer", async () => {
    for (const [fw, latest] of [["0.3.7", "0.3.7"], ["0.3.8", "0.3.7"], ["0.3.4", null]] as const) {
      const link = new FakeLink({ fw });
      behave(link);
      const { s, stages, until } = setup(link, fakeApi().api, { firmware: fakeFirmware({ latest }).fw });
      void s.start();
      await until("wifi");
      expect(stages).not.toContain("update_offer");
      await s.close();
    }
  });

  it("closing the sheet at the offer stops there: nothing installed, the port let go", async () => {
    const link = new FakeLink({ fw: "0.3.4" });
    behave(link);
    const firmware = fakeFirmware();
    const { s, until } = setup(link, fakeApi().api, { firmware: firmware.fw });
    void s.start();
    await until("update_offer");
    await s.close();
    s.acceptUpdate();
    await new Promise((r) => setTimeout(r, 20));
    expect(firmware.fw.install).not.toHaveBeenCalled();
    expect(link.closed).toBe(true);
  });

  it("no answer, firmware on the hub: offers the install; it installs, reopens and carries on", async () => {
    const link = new FakeLink();
    link.silent = true;
    const after = new FakeLink({ fw: "0.3.7", name: "Phonepilot Keyboard 7E09" });
    behave(after);
    const firmware = fakeFirmware({ reopen: async () => after });
    const { s, until } = setup(link, fakeApi().api, { firmware: firmware.fw });
    void s.start();
    await until("no_answer");
    expect(s.get().stage).toEqual({ k: "no_answer", why: "silent", firmware: "0.3.7" });
    expect(link.closed).toBe(true);
    void s.installFirmware();
    await until("wifi");
    expect(firmware.log).toEqual(["install", "reopen"]);
    expect(s.get().name).toBe("Phonepilot Keyboard 7E09");
  });

  it("no answer and no firmware on the hub: today's message, nothing to install", async () => {
    const link = new FakeLink();
    link.silent = true;
    const firmware = fakeFirmware({ latest: null });
    const { s, until } = setup(link, fakeApi().api, { firmware: firmware.fw });
    void s.start();
    await until("no_answer");
    expect(s.get().stage).toEqual({ k: "no_answer", why: "silent", firmware: null });
  });

  it("an install that fails says how to put the Keyboard in its bootloader by hand; a non-ESP32-S3 says so", async () => {
    for (const [err, words] of [[new FirmwareError("failed"), WORDS.installFailed], [new Error("odd"), WORDS.installFailed],
      [new FirmwareError("not_s3"), WORDS.notS3], [new FirmwareError("bad_image"), WORDS.badDownload]] as const) {
      const link = new FakeLink();
      link.silent = true;
      const firmware = fakeFirmware({ fail: err, reopen: async () => new FakeLink() });
      const { s, until } = setup(link, fakeApi().api, { firmware: firmware.fw });
      void s.start();
      await until("no_answer");
      await s.installFirmware();
      expect(s.get().stage).toEqual({ k: "failed", message: words });
      expect(firmware.fw.reopen).not.toHaveBeenCalled();
    }
    expect(WORDS.installFailed).toBe("The firmware couldn't be installed. Unplug the Phonepilot Keyboard, hold its BOOT button while you plug it back in, then try again.");
  });

  it("the Keyboard doesn't come back after the restart: Connect again", async () => {
    const link = new FakeLink({ fw: "0.3.4" });
    behave(link);
    const firmware = fakeFirmware();
    const { s, until } = setup(link, fakeApi().api, { firmware: firmware.fw });
    void s.start();
    await until("update_offer");
    s.acceptUpdate();
    await until("lost");
    expect(s.get().stage).toEqual({ k: "lost", restarted: true });
    expect(firmware.log).toEqual(["install", "reopen"]);
  });
});

describe("a Keyboard whose USB drops before it answers", () => {
  it("dropped before the first status (an erased Keyboard restarting in a loop): no answer, with the install, not unplugged", async () => {
    const link = new FakeLink();
    link.silent = true;
    const firmware = fakeFirmware();
    const { s, stages, until } = setup(link, fakeApi().api, { firmware: firmware.fw });
    void s.start();
    await until("connecting");
    link.pull();
    await until("no_answer");
    expect(s.get().stage).toEqual({ k: "no_answer", why: "dropped", firmware: "0.3.7" });
    expect(stages).not.toContain("lost");
    expect(WORDS.restarting).toBe("The Phonepilot Keyboard isn't running Phonepilot firmware yet (a blank or erased one keeps restarting). Install the firmware to carry on.");
  });

  it("dropped before the first status with no firmware to install: still no answer, never unplugged", async () => {
    const link = new FakeLink();
    link.silent = true;
    const { s, until } = setup(link, fakeApi().api);
    void s.start();
    await until("connecting");
    link.pull();
    await until("no_answer");
    expect(s.get().stage).toEqual({ k: "no_answer", why: "dropped", firmware: null });
  });

  it("dropped after it answered: unplugged, as before", async () => {
    const link = new FakeLink({ fw: "0.3.7" });
    behave(link);
    const { s, until } = setup(link, fakeApi().api, { firmware: fakeFirmware().fw });
    void s.start();
    await until("wifi");
    link.pull();
    await until("lost");
    expect(s.get().stage).toEqual({ k: "lost" });
  });

  it("a port that won't open: with firmware to install, no answer (unopened); without, the old sentence", async () => {
    const opener = async (): Promise<SetupLink> => {
      throw new DOMException("Failed to open serial port.", "NetworkError");
    };
    const a = setup(opener, fakeApi().api, { firmware: fakeFirmware().fw });
    await a.s.start();
    expect(a.s.get().stage).toEqual({ k: "no_answer", why: "unopened", firmware: "0.3.7" });
    const b = setup(opener, fakeApi().api, { firmware: fakeFirmware({ latest: null }).fw });
    await b.s.start();
    expect(b.s.get().stage).toEqual({ k: "failed", message: WORDS.cantOpen });
  });

  it("dropped, then Install: installs on the picked port, reopens and carries on", async () => {
    const link = new FakeLink();
    link.silent = true;
    const after = new FakeLink({ fw: "0.3.7", name: "Phonepilot Keyboard 7E09" });
    behave(after);
    const firmware = fakeFirmware({ reopen: async () => after });
    const { s, until } = setup(link, fakeApi().api, { firmware: firmware.fw });
    void s.start();
    await until("connecting");
    link.pull();
    await until("no_answer");
    void s.installFirmware();
    await until("wifi");
    expect(firmware.log).toEqual(["install", "reopen"]);
  });

  it("Set up over USB right after a firmware install connects on that port with no port list; if it isn't there, back to the start", async () => {
    const after = new FakeLink({ fw: "0.3.7" });
    behave(after);
    const open = vi.fn(async (): Promise<SetupLink> => new FakeLink());
    const firmware = fakeFirmware({ reopen: async () => after });
    const { s, until } = setup(open, fakeApi().api, { firmware: firmware.fw });
    void s.start({ reuse: true });
    await until("wifi");
    expect(open).not.toHaveBeenCalled();
    expect(firmware.fw.reopen).toHaveBeenCalledTimes(1);

    const g = setup(open, fakeApi().api, { firmware: fakeFirmware().fw });
    await g.s.start({ reuse: true });
    expect(g.s.get().stage).toEqual({ k: "idle" });
    expect(open).not.toHaveBeenCalled();
  });
});
