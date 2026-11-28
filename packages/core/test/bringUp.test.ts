import { DeviceCommand, type DeviceCommandInput, UNLOCK_MAX_ATTEMPTS } from "@phonepilot/contracts";
import { describe, expect, test } from "vitest";
import {
  ANDROID_DISMISS, BRING_UP_TIMING, canTypeBlind, commandsOf, GO_HOME, HOME_KEY, IOS_APP_NAME, LOCK, needsEnter, openAppSequence,
  IOS27_START_SHARING, IOS_KEYPAD_WAIT_MS, runSequence, SHARE_TEXT, SHEET_OUTSIDE_TAP, SHEET_SWIPE_DOWN, SWIPE_UP, UNLOCK_PROMPT, UNLOCK_STOP_AFTER, WAKE, WAKE_KEY, type Sequence,
} from "../src/index.js";

const all: Record<string, Sequence> = {
  "WAKE.android": WAKE.android, "WAKE.ios": WAKE.ios, "UNLOCK_PROMPT.android": UNLOCK_PROMPT.android, "UNLOCK_PROMPT.ios": UNLOCK_PROMPT.ios,
  ANDROID_DISMISS, "openAppSequence()": openAppSequence(), "GO_HOME.android": GO_HOME.android,
  "GO_HOME.ios": GO_HOME.ios, "LOCK.android": LOCK.android, "LOCK.ios": LOCK.ios,
};

describe("bring-up sequences", () => {
  test("every command in every sequence is a valid DeviceCommand", () => {
    for (const [name, seq] of Object.entries(all)) {
      for (const c of commandsOf(seq)) expect(DeviceCommand.safeParse(c).success, `${name}: ${JSON.stringify(c)}`).toBe(true);
    }
    expect(DeviceCommand.safeParse(SHEET_OUTSIDE_TAP).success).toBe(true);
    expect(DeviceCommand.safeParse(SHEET_SWIPE_DOWN).success).toBe(true);
  });

  test("iOS's sheet (iOS 27, measured): closed by a tap on the backdrop below the card, never near the top or on its buttons", () => {
    expect(SHEET_OUTSIDE_TAP).toMatchObject({ op: "tap", x: 0.5, y: 0.85 });
    // The card spans y 0.39-0.62 on an iPhone 16 Pro; its Start/Stop Sharing button is at IOS27_START_SHARING.
    expect((SHEET_OUTSIDE_TAP as { y: number }).y - IOS27_START_SHARING.y).toBeGreaterThan(0.2);
    expect(SHARE_TEXT.sheetStop).toContain("Stop Sharing");
    expect(SHARE_TEXT.sheetTitle).toContain("Screen Sharing");
  });

  test("no sequence types or stores a secret, and none uses set_secret / type_secret (the hub sends those itself)", () => {
    for (const seq of Object.values(all)) {
      for (const c of commandsOf(seq)) expect(["set_secret", "type_secret"]).not.toContain(c.op);
    }
  });

  test("wake is a key that does nothing in an app", () => {
    expect(commandsOf(WAKE.android)).toEqual([WAKE_KEY]);
    expect(commandsOf(WAKE.ios)).toEqual([WAKE_KEY]);
    expect(WAKE_KEY).toMatchObject({ op: "key", key: "RIGHT" });
  });

  test("prompts start with the go-home key and never press SPACE (it could press a focused button)", () => {
    expect(HOME_KEY).toEqual({ ios: { op: "key", key: "h", mods: ["GUI"] }, android: { op: "consumer", usage: "HOME" } });
    // iPhone (measured, iOS 27): GUI+H does not bring the keypad up; ESC asks to leave the lock screen (Face ID, then the
    // keypad ~3 s later); the second ESC, once the keypad is up, changes nothing there and closes a leftover Spotlight.
    const esc = { op: "key", key: "ESC", mods: [] };
    expect(UNLOCK_PROMPT.ios).toEqual([{ cmd: HOME_KEY.ios }, { waitMs: 600 }, { cmd: esc }, { waitMs: IOS_KEYPAD_WAIT_MS },
      { cmd: esc }, { waitMs: 300 }]);
    expect(IOS_KEYPAD_WAIT_MS).toBeGreaterThanOrEqual(3_500);
    expect(commandsOf(UNLOCK_PROMPT.android)).toEqual([HOME_KEY.android, SWIPE_UP]);
    for (const seq of Object.values(all)) {
      for (const c of commandsOf(seq)) expect(c.op === "key" && c.key === "SPACE", JSON.stringify(c)).toBe(false);
    }
  });

  test("the code is typed blind only when it needs no ENTER (stored bit false)", () => {
    expect(canTypeBlind(false)).toBe(true);
    expect(canTypeBlind(true)).toBe(false);
    expect(canTypeBlind(null)).toBe(false);
    expect(canTypeBlind(undefined)).toBe(false);
  });

  test("iPhone open app: GUI+H, ESC, ESC (GUI+SPACE toggles: Spotlight must be closed first), GUI+SPACE, type Phonepilot, ENTER", () => {
    expect(IOS_APP_NAME).toBe("Phonepilot");
    expect(openAppSequence()).toEqual([
      { cmd: { op: "key", key: "h", mods: ["GUI"] } }, { waitMs: 600 },
      { cmd: { op: "key", key: "ESC", mods: [] } }, { waitMs: 300 }, { cmd: { op: "key", key: "ESC", mods: [] } }, { waitMs: 400 },
      { cmd: { op: "key", key: " ", mods: ["GUI"] } }, { waitMs: 600 },
      { cmd: { op: "type", text: "Phonepilot", charDelayMs: 25 } }, { waitMs: 800 },
      { cmd: { op: "key", key: "ENTER", mods: [] } },
    ]);
  });

  test("go home and lock", () => {
    expect(commandsOf(GO_HOME.ios)).toEqual([{ op: "key", key: "h", mods: ["GUI"] }, { op: "key", key: "ESC", mods: [] }, { op: "key", key: "ESC", mods: [] }]);
    expect(commandsOf(GO_HOME.android)).toEqual([{ op: "consumer", usage: "HOME" }]);
    expect(commandsOf(LOCK.android)).toEqual([{ op: "consumer", usage: "POWER" }]);
    expect(commandsOf(LOCK.ios)).toEqual([{ op: "key", key: "q", mods: ["CTRL", "GUI"] }]);
  });

  test("timings are the ones the hub relies on", () => {
    expect(BRING_UP_TIMING).toMatchObject({ deadlineMs: 60_000, wakeReplyMs: 5_000, unlockedMs: 6_000, sharePromptMs: 8_000,
      sheetSettleMs: 1_200, iosUnlockSettleMs: 2_000, shareHelloMs: 12_000, androidSocketMs: 20_000, autoCooldownMs: 60_000 });
    // The wait for the app's wake answer covers its worst case (~3.5 s).
    expect(BRING_UP_TIMING.wakeReplyMs).toBeGreaterThan(3_500);
  });
});

describe("needsEnter", () => {
  test("all-digit codes of 4 or 6 need no ENTER; everything else does", () => {
    expect(needsEnter("1234")).toBe(false);
    expect(needsEnter("123456")).toBe(false);
    expect(needsEnter("12345")).toBe(true);
    expect(needsEnter("12345678")).toBe(true);
    expect(needsEnter("abcd")).toBe(true);
    expect(needsEnter("12 34")).toBe(true);
    expect(needsEnter("")).toBe(true);
  });
});

describe("runSequence", () => {
  test("sends commands in order and sleeps for each pause", async () => {
    const log: string[] = [];
    await runSequence(openAppSequence("Notes"),
      async (c: DeviceCommandInput) => { log.push(`cmd ${c.op}`); },
      async (ms) => { log.push(`wait ${ms}`); });
    expect(log).toEqual(["cmd key", "wait 600", "cmd key", "wait 300", "cmd key", "wait 400", "cmd key", "wait 600", "cmd type", "wait 800", "cmd key"]);
  });

  test("a failing send stops the sequence", async () => {
    const sent: string[] = [];
    await expect(runSequence(UNLOCK_PROMPT.android, async (c) => { sent.push(c.op); throw new Error("no ack"); }, async () => undefined))
      .rejects.toThrow("no ack");
    expect(sent).toEqual(["consumer"]);
  });
});

describe("the stop after failures", () => {
  test("two tries in a row without evidence, in front of the per-15-minutes limit", () => {
    expect(UNLOCK_STOP_AFTER).toBe(2);
    expect(UNLOCK_STOP_AFTER).toBeLessThan(UNLOCK_MAX_ATTEMPTS);
  });
});
