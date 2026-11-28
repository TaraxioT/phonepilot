import { USER_ACTIONS_HEADER } from "@phonepilot/contracts";
import { describe, expect, it } from "vitest";
import { agoText, commandText, ownerActionsText, parseUserActionsHeader } from "../src/userActions.js";

const enc = (v: unknown) => encodeURIComponent(JSON.stringify(v));

describe("parseUserActionsHeader", () => {
  it("reads a good header (the contract's UserActions), oldest first", () => {
    const actions = [
      { ts: 2, cmd: { op: "key", key: "ENTER", mods: [] }, ok: true },
      { ts: 1, cmd: { op: "tap", x: 0.5, y: 0.25, holdMs: 60 }, ok: false },
    ];
    expect(parseUserActionsHeader(enc({ actions }))).toEqual([actions[1], actions[0]]);
    expect(USER_ACTIONS_HEADER).toBe("x-user-actions");
  });

  it("an absent or empty header is no actions", () => {
    expect(parseUserActionsHeader(null)).toEqual([]);
    expect(parseUserActionsHeader(undefined)).toEqual([]);
    expect(parseUserActionsHeader("")).toEqual([]);
    expect(parseUserActionsHeader(enc({ actions: [] }))).toEqual([]);
  });

  it("a malformed header is ignored: bad encoding, not JSON, no actions array", () => {
    for (const bad of ["%E0%A4%A", "{", enc("hello"), enc(null), enc({ actions: "tap" }), enc({ nope: [] })]) {
      expect(parseUserActionsHeader(bad), bad).toEqual([]);
    }
  });

  it("an action that does not parse is skipped, the rest are kept", () => {
    const good = { ts: 5, cmd: { op: "consumer", usage: "HOME" }, ok: true };
    expect(parseUserActionsHeader(enc({ actions: [{ ts: "x", cmd: {}, ok: 1 }, good, 7] }))).toEqual([good]);
  });

  it("passes cut typed text through as sent (the hub cuts it at 200 characters and may mark the cut)", () => {
    const cut = `${"a".repeat(200)}…`;
    const [a] = parseUserActionsHeader(enc({ actions: [{ ts: 1, cmd: { op: "type", text: cut }, ok: true }] }));
    expect(a!.cmd).toEqual({ op: "type", text: cut });
    // More than USER_ACTIONS_MAX (the hub never sends that, but nothing is lost if it does).
    const many = Array.from({ length: 25 }, (_, i) => ({ ts: i, cmd: { op: "consumer", usage: "BACK" }, ok: true }));
    expect(parseUserActionsHeader(enc({ actions: many }))).toHaveLength(25);
  });
});

describe("owner actions in words", () => {
  it("how long ago", () => {
    expect(agoText(-500)).toBe("just now");
    expect(agoText(12_400)).toBe("12 s ago");
    expect(agoText(150_000)).toBe("3 min ago");
  });

  it("each command in the view's px, or in % without a view", () => {
    const view = { w: 461, h: 1024 };
    expect(commandText({ op: "tap", x: 0.5, y: 0.5 }, view)).toBe("tapped at (231, 512)");
    expect(commandText({ op: "tap", x: 0.5, y: 0.25 }, undefined)).toBe("tapped at 50% across, 25% down");
    expect(commandText({ op: "type", text: "hello" }, view)).toBe('typed "hello"');
    expect(commandText({ op: "key", key: "a", mods: ["GUI", "SHIFT"] }, view)).toBe("pressed Cmd+Shift+a");
    expect(commandText({ op: "consumer", usage: "POWER" }, view)).toBe("pressed the power button");
    expect(commandText({ op: "release_all" }, view)).toBe("sent release_all");
  });

  it("the block the AI gets", () => {
    const now = 100_000;
    const t = ownerActionsText([
      { ts: now - 12_000, ok: true, cmd: { op: "tap", x: 0.5, y: 0.5 } },
      { ts: now - 8_000, ok: true, cmd: { op: "type", text: "hello" } },
      { ts: now - 3_000, ok: true, cmd: { op: "consumer", usage: "HOME" } },
    ], { w: 461, h: 1024 }, now);
    expect(t).toBe([
      "The person is using this phone alongside you, from the website. Since your last request they did this (px of the 461×1024 view):",
      "- 12 s ago the person tapped at (231, 512)",
      '- 8 s ago the person typed "hello"',
      "- 3 s ago the person pressed Home",
      "The screen may have changed, so the screen you saw last is out of date: look again (layout or screen) before your next tap, tap_text, "
        + "long_press or swipe. Build on what they did rather than undoing it; it is their phone and they may be helping with the task.",
    ].join("\n"));
  });
});
