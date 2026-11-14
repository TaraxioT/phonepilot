import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { RigStatus, StartAgentRun } from "@esp-auto/contracts";
import { describe, expect, it } from "vitest";
import { buildSystemPrompt, phoneInWords } from "../src/prompt.js";

const agent: StartAgentRun = { runId: "run_01", rigId: "rig_01", kind: "agent", prompt: "Open Settings", platform: "ios" };
const repair: StartAgentRun = { ...agent, kind: "repair", prompt: "Repair recipe", repair: { recipeId: "rcp_9", version: 3, failedIndex: 2, error: "expect_timeout" } };
const status: RigStatus = { rigId: "rig_01", paused: false, activeRunId: "run_01",
  bridge: { online: true, mode: "abs_mouse", bleConnected: true, lastSeen: 1 },
  phone: { online: true, platform: "ios", screen: { w: 1206, h: 2622 }, appVer: "1.0", lastSeen: 1 } };

describe("buildSystemPrompt", () => {
  it("prompt names the platform and screen size", () => {
    const p = buildSystemPrompt(agent, status);
    expect(p).toContain("iOS");
    expect(p).toContain("1206×2622");
    expect(p).toContain("abs_mouse");
    const a = buildSystemPrompt({ ...agent, platform: "android" }, { ...status, phone: { ...status.phone, platform: "android", screen: { w: 1440, h: 3200 } } });
    expect(a).toContain("Android");
    expect(a).toContain("1440×3200");
  });

  it("states the working rules", () => {
    const p = buildSystemPrompt(agent, status);
    for (const s of ["mcp__phone__screen", "run_shortcut", "open_app", "tap_text", "phone_offline", "bridge_offline", "paused",
      "save_recipe", "finish"]) expect(p).toContain(s);
  });

  it("without approvals (the default): no approval step, but double-check recipients and text before sending", () => {
    const p = buildSystemPrompt(agent, status);
    expect(p).not.toMatch(/request_approval|## Approval/);
    expect(p).toContain("## Before sending");
    expect(p).toMatch(/double-check the recipient and the exact message text/);
  });

  it("with approvals: the approval section and request_approval", () => {
    const p = buildSystemPrompt(agent, status, { approvals: true });
    expect(p).toContain("## Approval");
    expect(p).toContain("request_approval");
    expect(p).not.toContain("## Before sending");
  });

  it("Android: layout first, diffs, screen only when pixels matter; apps that hide their screen", () => {
    const p = buildSystemPrompt({ ...agent, platform: "android" }, status);
    expect(p).toContain("Call mcp__phone__layout to look");
    expect(p).toContain("Prefer it for reading text");
    expect(p).toMatch(/"\+" were added, "-" removed, "~" changed/);
    expect(p).toContain("Nodes you saw before and that are not in the diff are still there");
    expect(p).toContain("Call mcp__phone__screen when you need to see pixels");
    expect(p).toContain("hide their screen from screen sharing");
    expect(p).toContain("After every step");
  });

  it("iOS: screen is the way to look; one fixed view space from the native screen", () => {
    const p = buildSystemPrompt(agent, status);
    expect(p).toContain("Call mcp__phone__screen to look");
    expect(p).not.toContain("mcp__phone__layout");
    expect(p).toContain("native screen 1206×2622 px (portrait), view 471×1024 px");
    expect(p).toContain("One pixel space for the whole run, the view: the phone screen scaled to 471×1024 px.");
    expect(p).toContain("Never convert or rescale");
    expect(p).not.toMatch(/now refer to|most recent observation/);
  });

  it("Android: open_app first (direct and instant), steps for predictable sequences, state flags", () => {
    const p = buildSystemPrompt({ ...agent, platform: "android" }, { ...status, phone: { ...status.phone, platform: "android", screen: { w: 1440, h: 3200 } } });
    expect(p).toContain("view 461×1024 px");
    expect(p).toContain("call open_app first, from wherever you are (on Android the phone opens it directly and instantly");
    expect(p).toContain("mcp__phone__steps runs up to 10 actions in one call");
    expect(p).toContain("Use single tools when the next step depends on what appears");
    expect(p).toContain('"now checked" or "now unchecked"');
    expect(p).toContain('"(no label)"');
  });

  it("without a known screen the view is stated with the first look", () => {
    expect(buildSystemPrompt(agent, undefined)).toContain("view W×H px (stated with your first look)");
  });

  it("screenshots go through save_screenshot, and persistent settings are never changed as a workaround", () => {
    for (const platform of ["ios", "android"] as const) {
      const p = buildSystemPrompt({ ...agent, platform }, status);
      expect(p).toContain("call save_screenshot");
      expect(p).toContain("Never try key combinations, Quick Settings tiles or other workarounds");
      expect(p).toContain("Do not change system settings, the Quick Settings layout or any other persistent phone configuration");
    }
  });

  it("says tools ride out a phone or bridge reconnect, and to finish failed only after that", () => {
    const p = buildSystemPrompt(agent, status);
    expect(p).toContain("about 45 s");
    expect(p).toContain("The phone was reconnecting");
    expect(p).not.toContain("retrying will not help");
  });

  it("repair prompt section present only for kind 'repair'", () => {
    expect(buildSystemPrompt(agent, status)).not.toMatch(/repair/i);
    const p = buildSystemPrompt(repair, status);
    expect(p).toMatch(/## Repair/);
    expect(p).toContain("rcp_9");
    expect(p).toContain("step 2");
    expect(p).toContain("expect_timeout");
  });

  it("names the phone in plain words; a start from an older Worker speaks of the user's phone", () => {
    const p = buildSystemPrompt({ ...agent, platform: "android", phoneId: "ph_01", phoneName: "iQOO" }, status);
    expect(p).toMatch(/^You are working on the phone "iQOO" \(Android\) for the user\./);
    expect(buildSystemPrompt({ ...agent, phoneId: "ph_02", phoneName: "George's iPhone" }, status)).toContain('the phone "George\'s iPhone" (iOS)');
    expect(buildSystemPrompt(agent, status)).toMatch(/^You are working on the user's iOS phone for the user\./);
    expect(phoneInWords({ platform: "android", phoneName: "  " })).toBe("the user's Android phone");
  });

  it("speaks of the Clicker and the phone, never a rig, board or bridge", () => {
    for (const a of [agent, repair, { ...agent, platform: "android" as const, phoneName: "iQOO" }]) {
      for (const approvals of [false, true]) {
        const p = buildSystemPrompt(a, status, { approvals });
        expect(p).toContain("The Clicker");
        expect(p).toContain("Clicker pointer mode abs_mouse");
        expect(p.replaceAll("bridge_offline", "").replaceAll("PhoneBridge", "")).not.toMatch(/\brigs?\b|\bboards?\b|\bbridge\b/i);
      }
    }
  });

  it("needs_clicker and a Clicker that stays offline end the run: never retried or worked around", () => {
    const p = buildSystemPrompt(agent, status);
    expect(p).toContain("needs_clicker (the Clicker is no longer attached to this phone)");
    expect(p).toContain("bridge_offline after the retries (the Clicker is offline), the run ends there");
    expect(p).toContain("Never retry, and never work around a missing Clicker.");
    expect(p).toContain("the user paused the AI on this phone");
  });

  it("works without a hub status", () => {
    const p = buildSystemPrompt(agent, undefined);
    expect(p).toContain("iOS");
    expect(p).toContain("unknown");
  });
});

describe("skills", () => {
  const skillsDir = join(fileURLToPath(new URL("..", import.meta.url)), "workspace/.claude/skills");

  it("skills directory contains SKILL.md with name/description frontmatter", () => {
    const names = readdirSync(skillsDir).sort();
    expect(names).toEqual(["android-basics", "ios-basics", "recipes"]);
    for (const n of names) {
      const md = readFileSync(join(skillsDir, n, "SKILL.md"), "utf8");
      const fm = /^---\n([\s\S]*?)\n---\n/.exec(md);
      expect(fm, n).not.toBeNull();
      expect(fm![1]).toMatch(new RegExp(`^name: ${n}$`, "m"));
      expect(fm![1]).toMatch(/^description: .{20,}$/m);
    }
  });
});
