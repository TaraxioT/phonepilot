// `phonepilot doctor`: what this computer has, grouped by the part of Phonepilot that needs it.
import { existsSync } from "node:fs";
import { homedir, platform } from "node:os";
import { join } from "node:path";
import { run, which } from "./exec.ts";
import { cfWhoami, wranglerWhoami } from "./cloudflare.ts";
import { pc } from "./ui.ts";

export type Part = "hub" | "runner" | "keyboard" | "iphone" | "android";

export interface Check {
  part: Part;
  name: string;
  ok: boolean;
  detail: string;
  /** How to get it, shown when missing. */
  fix?: string;
  optional?: boolean;
}

const mac = platform() === "darwin";

async function version(cmd: string, args = ["--version"]): Promise<string | null> {
  if (!which(cmd)) return null;
  const r = await run(cmd, args);
  if (r.code !== 0) return null;
  return (r.stdout || r.stderr).trim().split("\n")[0]!.replace(/^v/, "");
}

export function androidSdk(): string | null {
  const candidates = [process.env.ANDROID_HOME, process.env.ANDROID_SDK_ROOT, join(homedir(), "Library", "Android", "sdk"), join(homedir(), "Android", "Sdk")];
  return candidates.find((d) => d && existsSync(join(d, "platform-tools"))) ?? null;
}

export function pioPath(): string | null {
  const local = join(homedir(), ".platformio", "penv", "bin", "pio");
  return which("pio") ?? which("platformio") ?? (existsSync(local) ? local : null);
}

export async function claudeLoggedIn(): Promise<boolean | null> {
  if (!which("claude")) return null;
  const r = await run("claude", ["auth", "status"]);
  return /"loggedIn"\s*:\s*true/.test(r.stdout);
}

export async function checks(root?: string): Promise<Check[]> {
  const out: Check[] = [];
  const nodeMajor = Number(process.versions.node.split(".")[0]);
  out.push({ part: "hub", name: "Node.js 22+", ok: nodeMajor >= 22, detail: process.versions.node, fix: "https://nodejs.org (or `brew install node`)" });
  const git = await version("git");
  out.push({ part: "hub", name: "git", ok: !!git, detail: git ?? "not found", fix: mac ? "xcode-select --install" : "your package manager" });
  const pnpm = await version("pnpm");
  out.push({ part: "hub", name: "pnpm", ok: true, detail: pnpm ?? "not installed: Phonepilot runs it through npx", optional: true });
  if (root) {
    const [cf, wr] = await Promise.all([cfWhoami(), wranglerWhoami(root)]);
    out.push({ part: "hub", name: "Cloudflare (cf)", ok: cf.authenticated, detail: cf.authenticated ? `signed in${cf.email ? ` as ${cf.email}` : ""}` : "not signed in: setup opens the browser", optional: true });
    out.push({ part: "hub", name: "wrangler", ok: wr.loggedIn, detail: wr.loggedIn ? "signed in" : "not signed in: setup opens the browser", optional: true });
  }

  const claude = await version("claude");
  const logged = await claudeLoggedIn();
  out.push({ part: "runner", name: "Claude Code", ok: !!claude, detail: claude ?? "not found", fix: "npm install -g @anthropic-ai/claude-code" });
  out.push({ part: "runner", name: "Claude login", ok: logged === true, detail: logged ? "signed in" : "not signed in", fix: "claude auth login  (a Claude Pro or Max plan)" });
  out.push({ part: "runner", name: "macOS or Linux", ok: mac || platform() === "linux", detail: platform() });

  const pio = pioPath();
  out.push({ part: "keyboard", name: "PlatformIO", ok: !!pio, detail: pio ? "found" : "not found", fix: mac ? "brew install platformio" : "pipx install platformio", optional: true });

  if (mac) {
    const xcode = await version("xcodebuild", ["-version"]);
    out.push({ part: "iphone", name: "Xcode", ok: !!xcode, detail: xcode ?? "not found", fix: "Mac App Store → Xcode", optional: true });
    const xcodegen = await version("xcodegen", ["--version"]);
    out.push({ part: "iphone", name: "XcodeGen", ok: !!xcodegen, detail: xcodegen ?? "not found", fix: "brew install xcodegen", optional: true });
  }

  const sdk = androidSdk();
  out.push({ part: "android", name: "Android SDK", ok: !!sdk, detail: sdk ?? "not found", fix: "Android Studio, or `brew install --cask android-commandlinetools`", optional: true });
  const java = which("java") ? (await run("java", ["-version"])).stderr.split("\n")[0]?.trim() ?? "found" : null;
  out.push({ part: "android", name: "Java 17+", ok: !!java, detail: java ?? "not found", fix: mac ? "brew install openjdk@21" : "your package manager", optional: true });
  return out;
}

const PART_TITLE: Record<Part, string> = {
  hub: "Hub on Cloudflare",
  runner: "AI on this computer",
  keyboard: "Keyboard firmware",
  iphone: "iPhone app",
  android: "Android app",
};

export function formatChecks(list: Check[]): string {
  const lines: string[] = [];
  for (const part of Object.keys(PART_TITLE) as Part[]) {
    const items = list.filter((c) => c.part === part);
    if (!items.length) continue;
    lines.push(pc.bold(PART_TITLE[part]));
    for (const c of items) {
      const mark = c.ok ? pc.green("✔") : c.optional ? pc.yellow("○") : pc.red("✖");
      const fix = !c.ok && c.fix ? pc.dim(`  → ${c.fix}`) : "";
      lines.push(`  ${mark} ${c.name.padEnd(16)} ${pc.dim(c.detail)}${fix}`);
    }
    lines.push("");
  }
  return lines.join("\n").trimEnd();
}

export function partReady(list: Check[], part: Part): boolean {
  return list.filter((c) => c.part === part && !c.optional).every((c) => c.ok) && list.filter((c) => c.part === part).every((c) => c.ok || c.name === "pnpm");
}
