// The AI: Claude Code's Agent SDK running on this computer under the person's own Claude login, connected to the hub.
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { homedir, platform } from "node:os";
import { join } from "node:path";
import { hubUrl, readToken, setEnvValue, writeToken } from "../config.ts";
import { claudeLoggedIn } from "../doctor.ts";
import { run, which } from "../exec.ts";
import { pnpm } from "../repo.ts";
import { sleep, spin, streamed } from "../tasks.ts";
import { code, guard, p, pc, UserError } from "../ui.ts";
import type { Ctx } from "./hub.ts";

const mac = platform() === "darwin";
export const LABEL = "dev.phonepilot.runner";
export const macLog = () => join(homedir(), "Library", "Logs", "phonepilot-runner.log");
const unitFile = () => join(homedir(), ".config", "systemd", "user", "phonepilot-runner.service");

async function ensureClaude(): Promise<void> {
  if (!which("claude")) {
    p.note(`The AI runs inside Claude Code, on this computer, with your own Claude plan (Pro or Max).\nNo API key is used, and your login never leaves this machine.`, "Claude Code");
    const install = guard(await p.confirm({ message: `Install Claude Code now? (${code("npm install -g @anthropic-ai/claude-code")})`, initialValue: true }));
    if (!install) throw new UserError("Claude Code is needed for the AI.", "Install it from https://claude.com/claude-code, then run `phonepilot runner`.");
    await streamed("Installing Claude Code", (onLine) => run("npm", ["install", "-g", "@anthropic-ai/claude-code"], { onLine }), "Claude Code installed");
  }
  if (await spin("Checking your Claude login", async () => (await claudeLoggedIn()) === true, (ok) => (ok ? "Claude: signed in" : "Claude: not signed in"))) return;
  p.note(`Sign in with the Claude account whose plan the AI should use.\nPick ${pc.bold("Claude account with subscription")}, not an API key.`, "Sign in to Claude");
  await run("claude", ["auth", "login"], { inherit: true });
  if (!(await claudeLoggedIn())) throw new UserError("Claude still isn't signed in.", "Run `claude auth login`, then `phonepilot runner`.");
}

async function ensureToken(ctx: Ctx): Promise<void> {
  if (readToken()) return;
  p.log.warn("This computer doesn't have the hub's internal token yet.");
  const how = guard(await p.select({
    message: "How should it get one?",
    options: [
      { value: "paste", label: "Paste it", hint: "from the computer that set up the hub: ~/.config/phonepilot/internal-token" },
      { value: "rotate", label: "Make a new one and redeploy the hub", hint: "AI runners on other computers then need the new one" },
    ],
  }));
  if (how === "paste") {
    const t = guard(await p.password({ message: "Internal token", validate: (v) => (v && v.trim().length >= 32 ? undefined : "That's too short to be the token") }));
    writeToken(t.trim());
    return;
  }
  // No token on this computer: redeploy makes one and uploads it as the Worker's INTERNAL_TOKEN.
  const { redeploy } = await import("./hub.ts");
  await redeploy(ctx, { force: true });
}

function writeSystemdUnit(root: string): void {
  const node = process.execPath;
  const path = [join(node, ".."), "/usr/local/bin", "/usr/bin", "/bin"].join(":");
  mkdirSync(join(homedir(), ".config", "systemd", "user"), { recursive: true });
  writeFileSync(unitFile(), [
    "[Unit]",
    "Description=Phonepilot AI runner",
    "After=network-online.target",
    "",
    "[Service]",
    `ExecStart=${node} ${join(root, "agent", "dist", "runner.mjs")}`,
    `WorkingDirectory=${join(root, "agent")}`,
    `Environment=PATH=${path}`,
    "Restart=always",
    "RestartSec=10",
    "",
    "[Install]",
    "WantedBy=default.target",
    "",
  ].join("\n"));
}

/** Waits for the runner's log to say it reached the hub. */
async function waitConnected(since: number): Promise<boolean> {
  const s = p.spinner();
  s.start("Waiting for the AI to connect to the hub");
  const until = Date.now() + 30_000;
  while (Date.now() < until) {
    let text = "";
    if (mac) {
      const log = macLog();
      if (existsSync(log) && statSync(log).mtimeMs >= since - 1000) text = readFileSync(log, "utf8").slice(-20_000);
    } else {
      text = (await run("journalctl", ["--user", "-u", "phonepilot-runner", "--since", `@${Math.floor(since / 1000)}`, "--no-pager", "-o", "cat"])).stdout;
    }
    if (/runner socket: connected/.test(text)) {
      s.stop("The AI is connected to your hub");
      return true;
    }
    const failed = /cannot connect|rejected|unauthori[sz]ed|bad internal token/i.exec(text);
    if (failed) {
      s.error(`The AI couldn't connect: ${text.split("\n").reverse().find((l) => failed[0] && l.includes(failed[0])) ?? failed[0]}`);
      return false;
    }
    await sleep(1500);
  }
  s.error(`No connection yet. Check the log: ${mac ? `tail -f ${macLog()}` : "journalctl --user -u phonepilot-runner -f"}`);
  return false;
}

export async function setupRunner(ctx: Ctx): Promise<void> {
  const url = hubUrl(ctx.cfg);
  if (!url) throw new UserError("Set up the hub first, so the AI knows where to connect.", "Run `phonepilot setup` and pick the hub.");
  await ensureClaude();
  await ensureToken(ctx);
  setEnvValue("HUB_BASE_URL", url);
  const since = Date.now();
  if (mac) {
    await streamed("Installing the AI as a background service", (onLine) => pnpm(ctx.root, ["--filter", "@phonepilot/agent", "install-runner"], { onLine }), "AI runner installed (starts at login, restarts by itself)");
  } else if (platform() === "linux" && which("systemctl")) {
    await streamed("Building the AI runner", (onLine) => pnpm(ctx.root, ["--filter", "@phonepilot/agent", "build"], { onLine }), "AI runner built");
    writeSystemdUnit(ctx.root);
    const r = await run("systemctl", ["--user", "daemon-reload"]);
    if (r.code !== 0) throw new UserError("systemd (user) isn't available here.", "Run it in the foreground instead: pnpm --filter @phonepilot/agent dev");
    await run("systemctl", ["--user", "enable", "--now", "phonepilot-runner"]);
    await run("systemctl", ["--user", "restart", "phonepilot-runner"]);
    p.log.info(`Tip: ${code("loginctl enable-linger $USER")} keeps it running while you're logged out.`);
  } else {
    throw new UserError("Background install is for macOS (launchd) and Linux (systemd).", "Run it in the foreground: pnpm --filter @phonepilot/agent dev");
  }
  await waitConnected(since);
}

export async function runnerCommand(ctx: Ctx, sub: string | undefined): Promise<void> {
  switch (sub ?? "install") {
    case "install":
      return setupRunner(ctx);
    case "uninstall":
      if (mac) await streamed("Removing the AI runner", (onLine) => pnpm(ctx.root, ["--filter", "@phonepilot/agent", "uninstall-runner"], { onLine }), "AI runner removed (settings and log kept)");
      else await run("systemctl", ["--user", "disable", "--now", "phonepilot-runner"], { inherit: true });
      return;
    case "restart":
      if (mac) await run("launchctl", ["kickstart", "-k", `gui/${process.getuid?.()}/${LABEL}`], { inherit: true });
      else await run("systemctl", ["--user", "restart", "phonepilot-runner"], { inherit: true });
      p.log.success("Restarted");
      await waitConnected(Date.now());
      return;
    case "logs":
      if (mac) await run("tail", ["-n", "60", "-f", macLog()], { inherit: true });
      else await run("journalctl", ["--user", "-u", "phonepilot-runner", "-f"], { inherit: true });
      return;
    case "status": {
      if (mac) {
        const r = await run("launchctl", ["print", `gui/${process.getuid?.()}/${LABEL}`]);
        const state = /state = (\w+)/.exec(r.stdout)?.[1];
        p.log.info(r.code === 0 ? `launchd: ${state ?? "loaded"}` : "launchd: not installed");
      } else {
        const r = await run("systemctl", ["--user", "is-active", "phonepilot-runner"]);
        p.log.info(`systemd: ${r.stdout.trim() || "not installed"}`);
      }
      return;
    }
    default:
      throw new UserError(`Unknown runner command "${sub}".`, "Use install, uninstall, restart, logs or status.");
  }
}
