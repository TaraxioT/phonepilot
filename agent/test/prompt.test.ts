import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { SYSTEM_PROMPT_DYNAMIC_BOUNDARY } from "@anthropic-ai/claude-agent-sdk";
import type { RigStatus, StartAgentRun } from "@esp-auto/contracts";
import { describe, expect, it } from "vitest";
import { buildSystemPrompt, phoneInWords, promptText, staticPrompt } from "../src/prompt.js";

const agent: StartAgentRun = { runId: "run_01", rigId: "rig_01", kind: "agent", prompt: "Open Settings", platform: "ios" };
const repair: StartAgentRun = { ...agent, kind: "repair", prompt: "Repair recipe", repair: { recipeId: "rcp_9", version: 3, failedIndex: 2, error: "expect_timeout" } };
const status: RigStatus = { rigId: "rig_01", paused: false, activeRunId: "run_01",
  bridge: { online: true, mode: "abs_mouse", bleConnected: true, lastSeen: 1 },
  phone: { online: true, platform: "ios", screen: { w: 1206, h: 2622 }, appVer: "1.0", lastSeen: 1 } };
const androidStatus: RigStatus = { ...status, bridge: { ...status.bridge, mode: "touch" }, phone: { ...status.phone, platform: "android", screen: { w: 1440, h: 3200 } } };

/** The prompt as the model reads it. */
const text = (input: StartAgentRun, s: RigStatus | undefined, approvals = false) => promptText(buildSystemPrompt(input, s, { approvals }));

describe("buildSystemPrompt", () => {
  it("is a static block, the SDK cache boundary, then this run's block", () => {
    const blocks = buildSystemPrompt(agent, status);
    expect(blocks).toHaveLength(3);
    expect(blocks[1]).toBe(SYSTEM_PROMPT_DYNAMIC_BOUNDARY);
    expect(blocks[0]).toBe(staticPrompt("ios"));
    expect(blocks[2]).toMatch(/^## This run\n/);
  });

  it("the static block is identical across runs on a platform: no phone, screen, mode or repair details in it", () => {
    for (const platform of ["ios", "android"] as const) {
      const a = buildSystemPrompt({ ...agent, platform, phoneName: "iQOO" }, androidStatus)[0];
      const b = buildSystemPrompt({ ...repair, platform, runId: "run_02", phoneName: "Other" }, undefined)[0];
      expect(a).toBe(b);
      for (const s of ["iQOO", "1440", "461×1024", "pointer mode touch", "rcp_9", "run_0", "## This run"]) expect(a).not.toContain(s);
    }
    expect(staticPrompt("ios", { approvals: true })).not.toBe(staticPrompt("ios"));
  });

  it("this run's block names the platform, screen, view and pointer mode", () => {
    const p = buildSystemPrompt(agent, status)[2]!;
    expect(p).toContain("the user's iOS phone");
    expect(p).toContain("Native screen 1206×2622 px (portrait), view 471×1024 px, Clicker pointer mode abs_mouse.");
    const a = buildSystemPrompt({ ...agent, platform: "android" }, androidStatus)[2]!;
    expect(a).toContain("Android");
    expect(a).toContain("Native screen 1440×3200 px (portrait), view 461×1024 px");
  });

  it("states the working rules", () => {
    const p = text(agent, status);
    for (const s of ["screen", "run_shortcut", "open_app", "tap_text", "steps", "wait_for", "phone_offline", "bridge_offline", "paused",
      "save_recipe", "finish"]) expect(p).toContain(s);
  });

  it("inlines the platform's driving notes, so no turn is spent reading a skill; recipes stay on demand", () => {
    const ios = text(agent, status);
    expect(ios).toContain("## iOS");
    expect(ios).toContain("There is no back key");
    expect(ios).toContain("non_ascii_text");
    expect(ios).not.toContain("## Android");
    const android = text({ ...agent, platform: "android" }, androidStatus);
    expect(android).toContain("## Android");
    expect(android).toContain("text_not_found means no app or several apps match");
    expect(android).not.toContain("## iOS");
    for (const p of [ios, android]) {
      expect(p).not.toMatch(/ios-basics|android-basics/);
      expect(p).toContain("Read the recipes skill first");
    }
  });

  it("without approvals (the default): no approval step, but double-check recipients and text before sending", () => {
    const p = text(agent, status);
    expect(p).not.toMatch(/request_approval|## Approval/);
    expect(p).toContain("## Before sending");
    expect(p).toMatch(/double-check the recipient and the exact message text/);
  });

  it("with approvals: the approval section and request_approval", () => {
    const p = text(agent, status, true);
    expect(p).toContain("## Approval");
    expect(p).toContain("request_approval");
    expect(p).not.toContain("## Before sending");
  });

  it("Android: layout first, flags, diffs, screen only when pixels matter; apps that hide their screen", () => {
    const p = text({ ...agent, platform: "android" }, androidStatus);
    expect(p).toContain("Look with layout");
    expect(p).toContain("Read text from it rather than from OCR");
    expect(p).toMatch(/"\+" were added, "-" removed, "~" changed/);
    expect(p).toContain("Nodes you saw before that are not in the diff are still there");
    expect(p).toContain('"now checked" / "now unchecked"');
    expect(p).toContain('"(no label)"');
    expect(p).toContain("Call screen when you need pixels");
    expect(p).toContain("hide their screen from screen sharing");
    expect(p).toContain("After every action or batch");
  });

  it("iOS: screen is the way to look; one fixed view space", () => {
    const p = text(agent, status);
    expect(p).toContain("Look with screen");
    expect(p).toContain("The layout tool exists only on Android");
    expect(p).toContain("The whole run uses one pixel space, the view");
    expect(p).toContain("never convert or rescale");
  });

  it("open_app first, steps for predictable sequences with expect checkpoints", () => {
    const p = text({ ...agent, platform: "android" }, androidStatus);
    expect(p).toContain("Start with open_app to get into an app, from wherever you are: the phone opens it directly");
    expect(p).toContain("steps runs up to 10 actions in one call");
    expect(p).toContain('{"op":"expect","text":"George Mathew"}');
    expect(p).toContain("Use single tools when the next step depends on what appears");
    expect(text(agent, status)).toContain("run_shortcut is faster still");
  });

  it("without a known screen the view is stated with the first look", () => {
    expect(text(agent, undefined)).toContain("view W×H px (stated with your first look)");
  });

  it("screenshots go through save_screenshot, and persistent settings are never changed as a workaround", () => {
    for (const platform of ["ios", "android"] as const) {
      const p = text({ ...agent, platform }, status);
      expect(p).toContain("save_screenshot");
      expect(p).toContain("Never try key combinations, Quick Settings tiles or other workarounds");
      expect(p).toContain("do not change system settings, the Quick Settings layout or any other persistent phone configuration");
    }
  });

  it("says tools ride out a phone or Clicker reconnect, and to finish failed only after that", () => {
    const p = text(agent, status);
    expect(p).toContain("about 45 s");
    expect(p).toContain("The phone was reconnecting");
    expect(p).not.toContain("retrying will not help");
  });

  it("the finish summary is written for the user", () => {
    const p = text(agent, status);
    expect(p).toContain("Call finish exactly once, last.");
    expect(p).toContain("no error codes, ids or file paths");
  });

  it("repair prompt section present only for kind 'repair', in this run's block", () => {
    expect(text(agent, status)).not.toMatch(/repair/i);
    const [stat, , run] = buildSystemPrompt(repair, status);
    expect(stat).not.toMatch(/## Repair/);
    expect(run).toMatch(/## Repair/);
    expect(run).toContain("rcp_9");
    expect(run).toContain("step 2");
    expect(run).toContain("expect_timeout");
  });

  it("names the phone in plain words; a start from an older Worker speaks of the user's phone", () => {
    expect(text({ ...agent, platform: "android", phoneId: "ph_01", phoneName: "iQOO" }, status)).toContain('Phone: the phone "iQOO" (Android).');
    expect(text({ ...agent, phoneId: "ph_02", phoneName: "George's iPhone" }, status)).toContain('the phone "George\'s iPhone" (iOS)');
    expect(text(agent, status)).toContain("Phone: the user's iOS phone.");
    expect(phoneInWords({ platform: "android", phoneName: "  " })).toBe("the user's Android phone");
  });

  it("speaks of the Clicker and the phone, never a rig, board or bridge", () => {
    for (const a of [agent, repair, { ...agent, platform: "android" as const, phoneName: "iQOO" }]) {
      for (const approvals of [false, true]) {
        const p = text(a, status, approvals);
        expect(p).toContain("The Clicker");
        expect(p).toContain("Clicker pointer mode abs_mouse");
        expect(p.replaceAll("bridge_offline", "").replaceAll("PhoneBridge", "")).not.toMatch(/\brigs?\b|\bboards?\b|\bbridge\b/i);
      }
    }
  });

  it("needs_clicker and a Clicker that stays offline end the run: never retried or worked around", () => {
    const p = text(agent, status);
    expect(p).toContain("needs_clicker (the Clicker is no longer attached to this phone)");
    expect(p).toContain("bridge_offline after the retries (the Clicker is offline): the run ends there");
    expect(p).toContain("Never retry, and never work around a missing Clicker.");
    expect(p).toContain("the user paused the AI on this phone");
  });

  it("states rules plainly: no shouting", () => {
    for (const platform of ["ios", "android"] as const) {
      for (const approvals of [false, true]) expect(staticPrompt(platform, { approvals })).not.toMatch(/\b(MUST|NEVER|ALWAYS|CRITICAL|IMPORTANT)\b|!!/);
    }
  });

  it("works without a hub status", () => {
    const p = text(agent, undefined);
    expect(p).toContain("iOS");
    expect(p).toContain("unknown");
  });
});

describe("workspace", () => {
  const workspace = join(fileURLToPath(new URL("..", import.meta.url)), "workspace");
  const skillsDir = join(workspace, ".claude/skills");

  it("has only the recipes skill, with name/description frontmatter", () => {
    const names = readdirSync(skillsDir).sort();
    expect(names).toEqual(["recipes"]);
    for (const n of names) {
      const md = readFileSync(join(skillsDir, n, "SKILL.md"), "utf8");
      const fm = /^---\n([\s\S]*?)\n---\n/.exec(md);
      expect(fm, n).not.toBeNull();
      expect(fm![1]).toMatch(new RegExp(`^name: ${n}$`, "m"));
      expect(fm![1]).toMatch(/^description: .{20,}$/m);
    }
  });

  it("has no CLAUDE.md, which would be added to every run's context", () => {
    expect(readdirSync(workspace)).not.toContain("CLAUDE.md");
  });
});
