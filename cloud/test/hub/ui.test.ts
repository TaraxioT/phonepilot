// The `ui` command's pure parts: transliteration, run → screen state, the ≤ 2/s throttle, and Clicker names.
import { DeviceCommand } from "@phonepilot/contracts";
import { describe, expect, it } from "vitest";
import {
  clickerDisplayName, IDLE_RUN, nameFromHello, nextUiRun, toAscii, UI_MIN_INTERVAL_MS, UI_PHONE_MAX, UI_TASK_MAX, uiCommand, UiThrottle,
  type UiRunState,
} from "../../src/hub/ui.js";

describe("toAscii", () => {
  it("drops accents, maps punctuation, removes emoji and other scripts, collapses whitespace", () => {
    expect(toAscii("Zoë’s iPhone", 24)).toBe("Zoe's iPhone");
    expect(toAscii("Send “hi” — now…", 64)).toBe('Send "hi" - now...');
    expect(toAscii("Straße Ærø", 64)).toBe("Strasse AEro");
    expect(toAscii("📱 iQOO 11  ✓", 24)).toBe("iQOO 11");
    expect(toAscii("新しい電話", 24)).toBe("");
    expect(toAscii("line\nbreak\ttab", 24)).toBe("line break tab");
  });

  it("cuts to the limit with a trailing ellipsis", () => {
    const long = "Send the latest photo to Mum on WhatsApp and then reply to every unread message";
    const out = toAscii(long, UI_TASK_MAX);
    expect(out).toHaveLength(UI_TASK_MAX);
    expect(out.endsWith("...")).toBe(true);
    expect(toAscii("abcdef", 3)).toBe("abc");
    expect(toAscii("exactly", 7)).toBe("exactly");
  });
});

describe("nextUiRun", () => {
  const run = (events: Parameters<typeof nextUiRun>[2][], runId = "r1", start: UiRunState = IDLE_RUN) =>
    events.reduce((s, e) => nextUiRun(s, runId, e), start);

  it("a run is working from its first event; succeeded → done, failed → failed, cancelled → idle", () => {
    expect(run([{ type: "status", status: "queued" }])).toMatchObject({ runId: "r1", run: "working", step: 0 });
    expect(run([{ type: "status", status: "running" }, { type: "done", outcome: "succeeded", summary: "ok" }]).run).toBe("done");
    expect(run([{ type: "status", status: "running" }, { type: "status", status: "failed" }]).run).toBe("failed");
    expect(run([{ type: "status", status: "running" }, { type: "done", outcome: "cancelled", summary: "stopped" }]).run).toBe("idle");
  });

  it("counts actions and recipe steps; raw commands only until the run reports an action", () => {
    const tap = { type: "command" as const, cmd: { op: "tap" as const, x: 0.5, y: 0.5, holdMs: 60 }, ack: { t: "ack" as const, id: "a", ok: true, durMs: 1 } };
    expect(run([tap, tap]).step).toBe(2);
    const action = { type: "action" as const, action: { op: "system" as const, action: "home" as const }, ok: true };
    // The first action restarts the count at 1; later commands don't add.
    expect(run([tap, tap, action, tap, action]).step).toBe(2);
    expect(run([{ type: "recipe_step", index: 0, ok: true }, { type: "recipe_step", index: 1, ok: true }]).step).toBe(2);
  });

  it("a new run id starts over", () => {
    const first = run([{ type: "status", status: "running" }, { type: "recipe_step", index: 0, ok: true }, { type: "status", status: "succeeded" }]);
    expect(first).toMatchObject({ run: "done", step: 1 });
    expect(nextUiRun(first, "r2", { type: "status", status: "queued" })).toMatchObject({ runId: "r2", run: "working", step: 0, task: null });
  });
});

describe("uiCommand", () => {
  it("is a valid DeviceCommand within the schema limits; idle carries no task or step", () => {
    const busy = uiCommand("Zoë’s very long phone name that goes on", { runId: "r", run: "working", step: 4, task: "Text Mum “hi” 👋", actionSteps: true });
    expect(DeviceCommand.parse(busy)).toEqual(busy);
    expect(busy.phone.length).toBeLessThanOrEqual(UI_PHONE_MAX);
    expect(busy).toMatchObject({ op: "ui", run: "working", step: 4, task: 'Text Mum "hi"' });
    const idle = uiCommand("iQOO", { ...IDLE_RUN, task: "old" });
    expect(idle).toEqual({ op: "ui", phone: "iQOO", run: "idle" });
    expect(DeviceCommand.parse(uiCommand(null, IDLE_RUN))).toEqual({ op: "ui", phone: "", run: "idle" });
    expect(DeviceCommand.parse(uiCommand("iQOO", IDLE_RUN, "ph_1"))).toEqual({ op: "ui", phone: "iQOO", phoneId: "ph_1", run: "idle" });
  });
});

describe("UiThrottle", () => {
  const cmd = (step: number) => uiCommand("iQOO", { runId: "r", run: "working", step, task: "x", actionSteps: true });

  it("sends at most once per interval; the newest state waits and wins", () => {
    const t = new UiThrottle();
    expect(t.offer(cmd(1), 1000).send).toEqual(cmd(1));
    const second = t.offer(cmd(2), 1100);
    expect(second.send).toBeNull();
    expect(second.waitMs).toBe(UI_MIN_INTERVAL_MS - 100);
    expect(t.offer(cmd(3), 1200).send).toBeNull(); // replaces step 2
    expect(t.flush(1400).send).toBeNull(); // still too early
    expect(t.flush(1500).send).toEqual(cmd(3));
    expect(t.flush(1600)).toEqual({ send: null, waitMs: null }); // nothing pending
  });

  it("over 3 s of constant updates sends at most 2 per second", () => {
    const t = new UiThrottle();
    let sent = 0;
    for (let now = 0; now < 3000; now += 20) {
      if (t.offer(cmd(now / 20), now).send) sent++;
      if (t.flush(now).send) sent++;
    }
    expect(sent).toBeLessThanOrEqual(6);
    expect(sent).toBeGreaterThanOrEqual(5);
  });

  it("an unchanged state is not resent unless forced; reset() forgets what was sent", () => {
    const t = new UiThrottle();
    expect(t.offer(cmd(1), 0).send).toEqual(cmd(1));
    expect(t.offer(cmd(1), 5000)).toEqual({ send: null, waitMs: null });
    expect(t.offer(cmd(1), 5000, true).send).toEqual(cmd(1));
    t.reset();
    expect(t.offer(cmd(1), 9000).send).toEqual(cmd(1));
  });
});

describe("Clicker names", () => {
  it("hello name of any generation becomes Phonepilot Keyboard XXXX; else the MAC's last 4 hex digits; else Phonepilot Keyboard", () => {
    expect(nameFromHello("Phonepilot Keyboard F429")).toBe("Phonepilot Keyboard F429"); // fw ≥ 0.3.7
    expect(nameFromHello("Phonepilot Keyboard f429-A")).toBe("Phonepilot Keyboard F429");
    expect(nameFromHello("Tappet Keyboard F429")).toBe("Phonepilot Keyboard F429"); // fw 0.3.6
    expect(nameFromHello("Tappet Keyboard f429-A")).toBe("Phonepilot Keyboard F429");
    expect(nameFromHello("Clicker-f429")).toBe("Phonepilot Keyboard F429"); // fw 0.3.0–0.3.5
    expect(nameFromHello("Clicker-F429-T")).toBe("Phonepilot Keyboard F429");
    expect(nameFromHello("PhoneBridge-F429")).toBe("Phonepilot Keyboard F429");
    expect(nameFromHello("Phonepilot Keyboard")).toBe("Phonepilot Keyboard"); // no id: kept as it is
    expect(nameFromHello("Tappet Keyboard")).toBe("Phonepilot Keyboard"); // the former default name without an id
    expect(nameFromHello("My Tappet Keyboard")).toBe("My Tappet Keyboard");
    expect(nameFromHello("Desk clicker")).toBe("Desk clicker");
    expect(nameFromHello(undefined)).toBeNull();
    expect(clickerDisplayName("Phonepilot Keyboard F429", "AA:BB:CC:DD:EE:FF")).toBe("Phonepilot Keyboard F429");
    expect(clickerDisplayName("Clicker F429", "AA:BB:CC:DD:EE:FF")).toBe("Phonepilot Keyboard F429"); // stored before the renames
    expect(clickerDisplayName("Tappet Keyboard F429", null)).toBe("Phonepilot Keyboard F429");
    expect(clickerDisplayName("Tappet Keyboard", null)).toBe("Phonepilot Keyboard");
    expect(clickerDisplayName("Clicker-F429", null)).toBe("Phonepilot Keyboard F429");
    expect(clickerDisplayName("Desk clicker", null)).toBe("Desk clicker");
    expect(clickerDisplayName(null, "aa:bb:cc:dd:f4:29")).toBe("Phonepilot Keyboard F429");
    expect(clickerDisplayName(null, null)).toBe("Phonepilot Keyboard");
  });
});
