// `phonepilot`: set up and run your own Phonepilot. With no command it walks through everything.
import { existsSync } from "node:fs";
import { platform } from "node:os";
import { join, resolve } from "node:path";
import { hubUrl, loadConfig, readToken, type PhonepilotConfig } from "./config.ts";
import { checks, formatChecks } from "./doctor.ts";
import { run } from "./exec.ts";
import { clone, findCheckout, isCheckout, pnpm, REPO_URL } from "./repo.ts";
import { redeploy, setupHub, type Ctx } from "./steps/hub.ts";
import { setupKeyboard } from "./steps/keyboard.ts";
import { setupAndroid, setupIphone } from "./steps/phones.ts";
import { runnerCommand, setupRunner } from "./steps/runner.ts";
import { spin, streamed } from "./tasks.ts";
import { banner, code, guard, link, p, pc, step, UserError } from "./ui.ts";

declare const __VERSION__: string;
const VERSION = typeof __VERSION__ === "string" ? __VERSION__ : "dev";

const HELP = `
  ${pc.bold("Usage")}  phonepilot ${pc.dim("[command]")}

  ${pc.bold("Commands")}
    ${pc.cyan("setup")}              Walk through everything (the default)
    ${pc.cyan("doctor")}             Check what this computer has
    ${pc.cyan("deploy")}             Rebuild and redeploy the hub with your saved settings
    ${pc.cyan("runner")} ${pc.dim("[install|restart|logs|status|uninstall]")}
                       The AI on this computer
    ${pc.cyan("keyboard")}           Build and flash the Keyboard firmware
    ${pc.cyan("iphone")}             Build and install the iPhone app
    ${pc.cyan("android")}            Build and install the Android app
    ${pc.cyan("status")}             Where everything stands
    ${pc.cyan("open")}               Open your hub's website

  ${pc.bold("Options")}
    -h, --help         This help
    -v, --version      The version
    --dir <path>       The Phonepilot checkout to use (default: the one you're in)
`;

async function getCheckout(dirFlag?: string): Promise<string> {
  if (dirFlag) {
    const d = resolve(dirFlag);
    if (!isCheckout(d)) throw new UserError(`${d} isn't a Phonepilot checkout.`);
    return d;
  }
  const found = findCheckout();
  if (found) return found;
  p.note(`Phonepilot runs from its source code, which also holds the Keyboard firmware and\nthe phone apps you'll build. It comes from ${link(REPO_URL.replace(/\.git$/, ""))}.`, "Getting Phonepilot");
  const target = resolve(guard(await p.text({ message: "Where should it go?", placeholder: "./phonepilot", defaultValue: "./phonepilot" })) || "./phonepilot");
  if (isCheckout(target)) return target;
  if (existsSync(target)) throw new UserError(`${target} already exists and isn't a Phonepilot checkout.`, "Pick another folder.");
  await streamed("Downloading Phonepilot", (onLine) => clone(target, onLine), `Downloaded to ${target}`);
  return target;
}

async function ensureInstalled(root: string): Promise<void> {
  if (existsSync(join(root, "node_modules", ".modules.yaml")) && existsSync(join(root, "cloud", "node_modules", ".bin", "wrangler"))) return;
  await streamed("Installing dependencies", (onLine) => pnpm(root, ["install", "--frozen-lockfile"], { onLine }), "Dependencies installed");
}

type PartKey = "hub" | "runner" | "keyboard" | "iphone" | "android";
const PARTS: { key: PartKey; title: string; hint: string; run: (ctx: Ctx) => Promise<void> }[] = [
  { key: "hub", title: "The hub on Cloudflare", hint: "your website and the server your phones connect to", run: setupHub },
  { key: "runner", title: "The AI on this computer", hint: "Claude, with your own Claude plan", run: setupRunner },
  { key: "keyboard", title: "The Keyboard", hint: "flash an ESP32-S3 board over USB", run: setupKeyboard },
  { key: "iphone", title: "The iPhone app", hint: "build and install with Xcode", run: setupIphone },
  { key: "android", title: "The Android app", hint: "build and install with Gradle", run: setupAndroid },
];

async function wizard(dirFlag?: string): Promise<void> {
  p.intro(pc.bgCyan(pc.black(" setup ")));
  const root = await getCheckout(dirFlag);
  const cfg = loadConfig(root);
  const ctx: Ctx = { root, cfg };
  const list = await spin("Checking this computer", () => checks(root), "Checked this computer");
  p.note(formatChecks(list), "What you have");
  const blocking = list.filter((c) => !c.ok && !c.optional && c.part === "hub");
  if (blocking.length) throw new UserError(`Missing: ${blocking.map((c) => c.name).join(", ")}.`, blocking.map((c) => `${c.name}: ${c.fix}`).join("\n"));
  await ensureInstalled(root);

  const mac = platform() === "darwin";
  const available = PARTS.filter((part) => part.key !== "iphone" || mac);
  const done = (k: PartKey) => (k === "hub" ? !!cfg.hub?.url : k === "iphone" ? !!cfg.apple : k === "android" ? !!cfg.android : false);
  const picked = guard(await p.multiselect({
    message: "What should we set up? (space to toggle, enter to go)",
    options: available.map((part) => ({ value: part.key, label: part.title, hint: done(part.key) ? `${part.hint} · done before` : part.hint })),
    initialValues: available.filter((part) => !done(part.key) && part.key !== "android" && part.key !== "iphone").map((part) => part.key),
    required: true,
  }));
  const chosen = available.filter((part) => picked.includes(part.key));
  for (const [i, part] of chosen.entries()) {
    step(i + 1, chosen.length, part.title);
    try {
      await part.run(ctx);
    } catch (e) {
      if (!(e instanceof UserError)) throw e;
      p.log.error(e.message);
      if (e.hint) p.log.message(pc.dim(e.hint));
      if (i === chosen.length - 1) break;
      const next = guard(await p.confirm({ message: `Carry on with ${chosen[i + 1]!.title.toLowerCase()}?`, initialValue: part.key !== "hub" }));
      if (!next) break;
    }
  }
  finish(cfg);
}

function finish(cfg: PhonepilotConfig): void {
  const url = hubUrl(cfg);
  const lines = url
    ? [
        `${pc.bold("Your Phonepilot:")} ${link(url)}`,
        "",
        `${pc.dim("1.")} Sign in with an emailed code.`,
        `${pc.dim("2.")} ${pc.bold("Add phone")}, scan the code with the phone, and follow the steps.`,
        `${pc.dim("3.")} Type a task for the AI, or tap on the live screen yourself.`,
        "",
        pc.dim(`Later: ${code("phonepilot status")} · ${code("phonepilot deploy")} · ${code("phonepilot runner logs")}`),
      ]
    : [`Run ${code("phonepilot")} again to set up the hub.`];
  p.outro(lines.join("\n"));
}

async function status(ctx: Ctx): Promise<void> {
  p.intro(pc.bgCyan(pc.black(" status ")));
  const { cfg } = ctx;
  const url = hubUrl(cfg);
  const rows: string[] = [];
  rows.push(`${pc.dim("Checkout")}   ${ctx.root}`);
  rows.push(`${pc.dim("Hub     ")}   ${url ? link(url) : pc.yellow("not set up")}`);
  if (cfg.hub) rows.push(`${pc.dim("Worker  ")}   ${cfg.hub.workerName} · D1 ${cfg.hub.d1.name} · R2 ${cfg.hub.r2Bucket}`);
  if (cfg.access) rows.push(`${pc.dim("Sign-in ")}   ${cfg.access.emails.join(", ")} ${pc.dim(`via ${cfg.access.teamDomain}`)}`);
  rows.push(`${pc.dim("Token   ")}   ${readToken() ? "on this computer" : pc.yellow("missing")}`);
  rows.push(`${pc.dim("iPhone  ")}   ${cfg.apple ? `${cfg.apple.bundlePrefix} (team ${cfg.apple.teamId})` : pc.dim("not built here")}`);
  rows.push(`${pc.dim("Android ")}   ${cfg.android ? cfg.android.applicationId : pc.dim("not built here")}`);
  p.note(rows.join("\n"), "Phonepilot");
  if (url) {
    await spin(`Calling ${url}`, async () => {
      const r = await fetch(`${url}/app/status`, { redirect: "manual", signal: AbortSignal.timeout(8000) });
      if (!(r.status === 401 || r.status === 200)) throw new Error(`The hub answered ${r.status}`);
    }, "Hub is answering");
  }
  await runnerCommand(ctx, "status");
  p.outro("");
}

function parseArgs(argv: string[]): { cmd?: string; rest: string[]; dir?: string; help: boolean; version: boolean; force: boolean } {
  const rest: string[] = [];
  let dir: string | undefined;
  let help = false;
  let version = false;
  let force = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "-h" || a === "--help") help = true;
    else if (a === "-v" || a === "--version") version = true;
    else if (a === "--force") force = true;
    else if (a === "--dir") dir = argv[++i];
    else if (a.startsWith("--dir=")) dir = a.slice(6);
    else rest.push(a);
  }
  return { cmd: rest.shift(), rest, dir, help, version, force };
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  if (args.version) return void console.log(VERSION);
  banner(VERSION);
  if (args.help || args.cmd === "help") return void console.log(HELP);
  if (!args.cmd || args.cmd === "setup" || args.cmd === "init") return wizard(args.dir);

  const root = await getCheckout(args.dir);
  const ctx: Ctx = { root, cfg: loadConfig(root) };
  switch (args.cmd) {
    case "doctor": {
      const list = await spin("Checking this computer", () => checks(root), "Checked");
      p.note(formatChecks(list), "What you have");
      return;
    }
    case "deploy":
      await ensureInstalled(root);
      p.intro(pc.bgCyan(pc.black(" deploy ")));
      await redeploy(ctx, { force: args.force });
      return p.outro(`Deployed: ${link(hubUrl(ctx.cfg) ?? "")}`);
    case "runner":
      await ensureInstalled(root);
      return runnerCommand(ctx, args.rest[0]);
    case "keyboard":
      return setupKeyboard(ctx);
    case "iphone":
    case "ios":
      await ensureInstalled(root);
      return setupIphone(ctx);
    case "android":
      await ensureInstalled(root);
      return setupAndroid(ctx);
    case "status":
      return status(ctx);
    case "open": {
      const url = hubUrl(ctx.cfg);
      if (!url) throw new UserError("No hub yet.", "Run `phonepilot setup`.");
      await run(platform() === "darwin" ? "open" : "xdg-open", [url]);
      return;
    }
    default:
      console.log(HELP);
      throw new UserError(`Unknown command "${args.cmd}".`);
  }
}

main().catch((e: unknown) => {
  if (e instanceof UserError) {
    p.log.error(e.message);
    if (e.hint) p.log.message(pc.dim(e.hint));
    p.outro(pc.dim("Fix that and run the same command again. Finished steps are remembered."));
    process.exit(1);
  }
  console.error(e);
  process.exit(1);
});
