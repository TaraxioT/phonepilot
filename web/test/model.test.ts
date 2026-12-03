// The pure parts: the phone model (a pushed hub status and a fresh GET agree), Clicker notes, unread counts, task
// steps in plain words, the composer's banner, and the Neo tokens in styles.css.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { PhoneListResponse, PhoneSummary, RigStatus, StoredRunEvent } from "@phonepilot/contracts";
import phoneList from "@phonepilot/contracts/fixtures/PhoneListResponse.default.json";
import noClicker from "@phonepilot/contracts/fixtures/PhoneSummary.no_clicker.json";
import phoneOnly from "@phonepilot/contracts/fixtures/RigStatus.phone_only.json";
import phonesFirst from "@phonepilot/contracts/fixtures/RigStatus.phones_first.json";
import { describe, expect, it } from "vitest";
import { composerBlock } from "../src/components/Composer";
import { clickerNote, countUnread } from "../src/live";
import { createMockDb, hubStatus, phoneSummary } from "../src/mocks/db";
import { applyStatus, dotState, finishOnPhone, headerLine, loopMood, loopOf, loopRows, loopWord, rowLine } from "../src/phones";
import { describeAction, taskView } from "../src/timeline";
import { BANNED } from "./util";

const list = PhoneListResponse.parse(phoneList).phones;
const iqoo = list[0]!;
const iphone = list[1]!;

describe("phones", () => {
  it("a pushed status keeps a phone as GET /api/phones described it", () => {
    const st = RigStatus.parse(phonesFirst);
    const after = applyStatus(iqoo, st);
    expect(PhoneSummary.parse(after)).toMatchObject({ id: "ph_01", online: true, hubId: "rig_01",
      clicker: { state: "here", name: "Clicker F429", online: true, connected: true } });
    expect(after.lastActivity).toEqual(iqoo.lastActivity);
  });

  it("an attach still pending reads as pending; a phone with no Clicker as none", () => {
    expect(applyStatus(iphone, RigStatus.parse(phonesFirst)).clicker.state).toBe("pending");
    const lone = applyStatus(PhoneSummary.parse({ ...noClicker, id: "ph_03" }), RigStatus.parse(phoneOnly));
    expect(lone.clicker).toEqual({ state: "none", online: false, connected: false });
    expect(lone.hubId).toBe("phone:ph_03");
    expect(lone.onboarding).toBe(true);
  });

  it("the iPhone's finish step names every Bluetooth name a Keyboard can have", () => {
    expect(finishOnPhone("ios")).toBe("Finish on the iPhone: Settings → Bluetooth, then tap the Phonepilot Keyboard (listed as Phonepilot Keyboard…, or Tappet Keyboard… or Clicker-… if it isn't updated yet).");
    expect(finishOnPhone("android")).toBe("Finish on the phone: tap Pair.");
  });

  it("a status that doesn't list the phone leaves it alone (it moved; the list is refetched)", () => {
    expect(applyStatus(iqoo, RigStatus.parse(phoneOnly))).toBe(iqoo);
  });

  it("the mock's summaries are the same mapping as live patches", () => {
    const db = createMockDb("two-phones");
    for (const p of db.phones) {
      const summary = phoneSummary(db, p);
      expect(applyStatus(summary, hubStatus(db, summary.hubId))).toEqual(summary);
    }
  });

  it("status dot, row line and header line", () => {
    expect(dotState(iqoo)).toBe("ready");
    expect(dotState({ ...iqoo, activeRunId: "run_9" })).toBe("working");
    expect(dotState({ ...iqoo, online: false })).toBe("offline");
    expect(rowLine({ ...iqoo, activeRunId: "run_9" })).toEqual({ text: "AI is working…", tone: "working" });
    expect(rowLine(iqoo).text).toBe("Sent the photo to Mum");
    expect(rowLine({ ...iphone, online: true }).text).toBe("Phonepilot Keyboard on iQOO");
    expect(headerLine(iqoo)).toBe("Ready · Clicker F429");
  });

  it("the composer's banner: no Clicker, Clicker elsewhere (with an update when needed), offline", () => {
    expect(composerBlock(PhoneSummary.parse(noClicker), true)?.text).toBe("Attach a Phonepilot Keyboard so the AI can tap");
    expect(composerBlock(PhoneSummary.parse(noClicker), false)?.text).toBe("Attach a Phonepilot Keyboard so the AI can work on this phone");
    expect(composerBlock({ ...iphone, clicker: { ...iphone.clicker, updateTo: undefined } }, false)).toEqual({ kind: "use", text: "Phonepilot Keyboard on iQOO" });
    expect(composerBlock(iphone, false)).toEqual({ kind: "use", text: "Phonepilot Keyboard on iQOO", update: "Update the Phonepilot Keyboard to 0.3.0 to switch between two iPhones." });
    expect(composerBlock({ ...iqoo, online: false }, false)).toEqual({ kind: "offline", text: "iQOO is offline. Open Phonepilot on it." });
    expect(composerBlock(iqoo, false)).toBeNull();
  });

  it("Clicker changes become system messages", () => {
    const none = PhoneSummary.parse(noClicker);
    expect(clickerNote(iqoo, none, 1)).toEqual({ at: 1, text: "Clicker F429 detached", glyph: "none" });
    expect(clickerNote(none, { ...iqoo, clicker: { ...iqoo.clicker, state: "pending" } }, 1)?.text).toBe("Attaching Clicker F429. Finish on the phone.");
    expect(clickerNote({ ...iqoo, clicker: { ...iqoo.clicker, state: "pending" } }, iqoo, 1)?.text).toBe("Clicker F429 attached");
    expect(clickerNote(iphone, { ...iphone, clicker: { ...iphone.clicker, state: "here" } }, 1)?.text).toBe("Clicker F429 moved to iPhone");
    expect(clickerNote(iqoo, iqoo)).toBeNull();
  });

  it("unread: tasks that ended after the conversation was last read", () => {
    const runs = { runs: [
      { id: "a", rigId: "r", kind: "agent" as const, status: "succeeded" as const, prompt: "x", recipeId: null, recipeVersion: null, summary: null, startedAt: 1, endedAt: 50, phoneId: "p1" },
      { id: "b", rigId: "r", kind: "agent" as const, status: "succeeded" as const, prompt: "x", recipeId: null, recipeVersion: null, summary: null, startedAt: 1, endedAt: 150, phoneId: "p1" },
      { id: "c", rigId: "r", kind: "agent" as const, status: "running" as const, prompt: "x", recipeId: null, recipeVersion: null, summary: null, startedAt: 1, endedAt: null, phoneId: "p1" },
      { id: "d", rigId: "r", kind: "agent" as const, status: "failed" as const, prompt: "x", recipeId: null, recipeVersion: null, summary: null, startedAt: 1, endedAt: 150, phoneId: "p2" },
    ] };
    expect(countUnread(runs, { p1: 100 })).toEqual({ p1: 1 });
  });
});

describe("task steps", () => {
  const ev = (seq: number, event: unknown) => StoredRunEvent.parse({ runId: "r", seq, ts: seq * 1000, event });

  it("plain words, never coordinates", () => {
    expect(describeAction({ op: "tap", x: 0.42, y: 0.31 })).toBe("Tapped the screen");
    expect(describeAction({ op: "open_app", name: "WhatsApp" })).toBe("Opened WhatsApp");
    expect(describeAction({ op: "tap_text", text: "Mum", occurrence: 1, approve: false })).toBe("Tapped “Mum”");
    expect(describeAction({ op: "system", action: "home" })).toBe("Went to the home screen");
    expect(describeAction({ op: "key", key: "ENTER", mods: [] })).toBe("Pressed Enter");
  });

  it("each screenshot carries the taps since the one before; the AI's words count only until the next step", () => {
    const view = taskView([
      ev(1, { type: "status", status: "running" }),
      ev(2, { type: "agent_text", text: "Opening WhatsApp" }),
      ev(3, { type: "action", action: { op: "open_app", name: "WhatsApp" }, ok: true }),
      ev(4, { type: "frame", frameKey: "f/1.jpg", w: 10, h: 20 }),
      ev(5, { type: "action", action: { op: "tap", x: 0.4, y: 0.2 }, ok: true }),
      ev(6, { type: "action", action: { op: "tap_text", text: "Send", occurrence: 1, approve: false }, ok: false, error: "text_not_found" }),
      ev(7, { type: "frame", frameKey: "f/2.jpg", w: 10, h: 20 }),
    ]);
    expect(view.steps.map((s) => [s.text, s.state, s.error])).toEqual([
      ["Opened WhatsApp", "done", undefined], ["Tapped the screen", "done", undefined], ["Tapped “Send”", "failed", "Couldn't find it on the screen"],
    ]);
    expect(view.shots.map((s) => s.markers)).toEqual([[], [{ kind: "tap", x: 0.4, y: 0.2 }]]);
    expect(view.shots[1]!.caption).toBe("After step 3 · tapped “Send”");
    expect(view.words).toBeNull();
    expect(taskView([ev(1, { type: "agent_text", text: "Looking" })]).words).toBe("Looking");
  });
});

describe("the loop (eyes, touch, hands)", () => {
  const base = PhoneSummary.parse(noClicker);
  const withKeyboard = (over: Partial<PhoneSummary["clicker"]>, phone: Partial<PhoneSummary> = {}): PhoneSummary => ({
    ...base, online: true, ...phone,
    clicker: { state: "here", id: "c1", name: "Phonepilot Keyboard 3D89", online: true, connected: true, ...over },
  });

  it("no Keyboard: eyes only, a setup gap, 2 of 4", () => {
    const p = { ...base, online: true };
    expect(loopOf(p)).toEqual({ eyes: "on", touch: "off", hands: "off" });
    expect(loopMood(p)).toBe("setup");
    expect(loopWord(p)).toBe("2 of 4");
  });

  it("everything connected closes the loop", () => {
    const p = withKeyboard({});
    expect(loopOf(p)).toEqual({ eyes: "on", touch: "on", hands: "on" });
    expect(loopMood(p)).toBe("ready");
    expect(loopWord(p)).toBe("Ready");
  });

  it("an offline Keyboard on this phone breaks the hands link, not the others", () => {
    const p = withKeyboard({ online: false });
    expect(loopOf(p).hands).toBe("broken");
    expect(loopMood(p)).toBe("broken");
    expect(loopRows(p).find((r) => r.id === "hands")?.status).toBe("Offline");
  });

  it("attaching shows touch as connecting; a task in progress is working", () => {
    expect(loopOf(withKeyboard({ state: "pending", connected: false })).touch).toBe("pending");
    expect(loopMood(withKeyboard({}, { activeRunId: "r1" }))).toBe("working");
  });

  it("AssistiveTouch off only cuts touch when the hub doesn't switch it itself", () => {
    expect(loopOf(withKeyboard({}, { platform: "ios", hands: { auto: true, state: "off" } })).touch).toBe("on");
    expect(loopOf(withKeyboard({}, { platform: "ios", hands: { auto: false, state: "off" } })).touch).toBe("off");
  });
});

describe("Neo tokens", () => {
  const tokens = JSON.parse(readFileSync(resolve(__dirname, "../../design/tokens.json"), "utf8")) as { color: Record<"light" | "dark", Record<string, string>> };
  const css = readFileSync(resolve(__dirname, "../src/styles.css"), "utf8");
  const kebab = (s: string) => s.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`);
  const block = (start: string) => {
    const i = css.indexOf(start);
    return css.slice(i, css.indexOf("}", i));
  };

  it.each(["light", "dark"] as const)("styles.css carries every %s colour role from tokens.json", (theme) => {
    const blocks = theme === "light" ? [block(":root {")] : [block(':root:not([data-theme="light"]) {'), block(':root[data-theme="dark"] {')];
    for (const b of blocks) {
      for (const [role, value] of Object.entries(tokens.color[theme])) {
        expect(b, `--${kebab(role)}`).toContain(`--${kebab(role)}: ${value};`);
      }
    }
  });

  it("every animation has a reduced-motion variant", () => {
    expect(css).toContain("@media (prefers-reduced-motion: reduce)");
  });
});

describe("install manifest", () => {
  it("says what Phonepilot does in UI words (the browser shows it when installing)", () => {
    const manifest = JSON.parse(readFileSync(resolve(__dirname, "../public/manifest.webmanifest"), "utf8")) as { description: string };
    expect(manifest.description).not.toMatch(BANNED);
    expect(manifest.description).not.toMatch(/\b(ESP32|HID)\b/);
  });
});
