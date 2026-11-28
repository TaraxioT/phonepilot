// The hub: one Cloudflare Worker (website, phone and Keyboard sockets, Durable Objects, D1, R2, a Workflow, a cron),
// on a domain of the person's choosing, behind Cloudflare Access.
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import {
  accessOrg, cfLogin, cfWhoami, createAccessOrg, deployedUrls, dnsRecordsNamed, ensureD1, ensureOneTimePin, ensureR2,
  listD1, listZones, liveRuns, upsertAccess, withSecretsFile, wrangler, wranglerLogin, wranglerWhoami, type Account,
} from "../cloudflare.ts";
import { hubUrl, readToken, saveConfig, writeToken, type PhonepilotConfig } from "../config.ts";
import { stageFirmware } from "../firmware.ts";
import { pnpm } from "../repo.ts";
import { VERSION } from "../version.ts";
import { sleep, spin, streamed } from "../tasks.ts";
import { code, guard, link, p, pc, UserError } from "../ui.ts";
import { DEPLOY_CONFIG, validLabel, validWorkerName, writeDeployConfig } from "../wranglerConfig.ts";

export interface Ctx {
  root: string;
  cfg: PhonepilotConfig;
}

const WORKERS_DEV = "__workers_dev__";
const NEW_DB = "__new__";

export async function signIn(root: string): Promise<{ email?: string; accounts: Account[] }> {
  let who = await spin("Checking your Cloudflare sign-in", cfWhoami, (w) => (w.authenticated ? `Cloudflare: signed in${w.email ? ` as ${w.email}` : ""}` : "Cloudflare: not signed in yet"));
  if (!who.authenticated) {
    p.note(`A browser window opens. Approve ${pc.bold("Cloudflare CLI")} and come back here.\nIt lets Phonepilot pick your domain and set up the sign-in page.`, "Sign in to Cloudflare (1 of 2)");
    await cfLogin();
    who = await cfWhoami();
    if (!who.authenticated) throw new UserError("Still not signed in to Cloudflare.", "Run `npx cf auth login`, then try again.");
  }
  const wr = await spin("Checking wrangler's sign-in", () => wranglerWhoami(root), (w) => (w.loggedIn ? "wrangler: signed in" : "wrangler: not signed in yet"));
  if (!wr.loggedIn) {
    p.note(`One more browser window, for ${pc.bold("wrangler")}, the tool that uploads the hub.`, "Sign in to Cloudflare (2 of 2)");
    await wranglerLogin(root);
    if (!(await wranglerWhoami(root)).loggedIn) throw new UserError("wrangler isn't signed in.", "Run `npx wrangler login` in the cloud/ folder, then try again.");
  }
  return who;
}

async function pickAccount(ctx: Ctx, accounts: Account[]): Promise<Account> {
  if (!accounts.length) throw new UserError("This Cloudflare login has no accounts.");
  const known = accounts.find((a) => a.id === ctx.cfg.cloudflare?.accountId);
  if (accounts.length === 1) return accounts[0]!;
  const id = guard(await p.select({
    message: "Which Cloudflare account should run the hub?",
    options: accounts.map((a) => ({ value: a.id, label: a.name, hint: a.id === known?.id ? "used last time" : undefined })),
    initialValue: known?.id,
  }));
  return accounts.find((a) => a.id === id)!;
}

async function pickHostname(ctx: Ctx, accountId: string): Promise<{ hostname: string | null; zone: string | null }> {
  const zones = await spin("Looking up your domains", () => listZones(accountId), (z) => `${z.length} domain${z.length === 1 ? "" : "s"} on this account`);
  const prevZone = ctx.cfg.hub?.zone ?? undefined;
  const zone = guard(await p.select({
    message: "Where should your hub live?",
    options: [
      ...zones.map((z) => ({ value: z.name, label: z.name, hint: z.status === "pending" ? "not active yet" : undefined })),
      { value: WORKERS_DEV, label: "No domain: a free workers.dev address", hint: "you can move to a domain later" },
    ],
    initialValue: prevZone ?? (zones.length ? zones[0]!.name : WORKERS_DEV),
    maxItems: 10,
  }));
  if (zone === WORKERS_DEV) return { hostname: null, zone: null };

  const prevSub = ctx.cfg.hub?.hostname && ctx.cfg.hub.zone === zone ? (ctx.cfg.hub.hostname === zone ? "@" : ctx.cfg.hub.hostname.slice(0, -(zone.length + 1))) : "phonepilot";
  for (;;) {
    const sub = guard(await p.text({
      message: `Which address on ${pc.bold(zone)}?`,
      placeholder: prevSub,
      defaultValue: prevSub,
      validate: (v) => {
        const s = (v || prevSub).trim().toLowerCase();
        if (s === "@") return undefined;
        return s.split(".").every(validLabel) ? undefined : "Letters, digits and hyphens only (or @ for the domain itself)";
      },
    })).trim().toLowerCase() || prevSub;
    const hostname = sub === "@" ? zone : `${sub}.${zone}`;
    const zoneId = (await listZones(accountId)).find((z) => z.name === zone)?.id;
    const records = zoneId ? await dnsRecordsNamed(accountId, zoneId, hostname) : [];
    if (!records.length || ctx.cfg.hub?.hostname === hostname) {
      p.log.info(`Your hub: ${link(`https://${hostname}`)}`);
      return { hostname, zone };
    }
    // A Worker's custom domain shows up as AAAA 100::.
    const what = records.map((r) => (r.type === "AAAA" && r.content === "100::" ? "another Worker" : `${r.type} ${r.content}`)).join(", ");
    const next = guard(await p.select({
      message: `${hostname} already points somewhere (${what}). Cloudflare won't attach the hub there until that DNS record is gone.`,
      options: [
        { value: "other", label: "Pick another address" },
        { value: "anyway", label: "I'll remove the record. Continue" },
      ],
    }));
    if (next === "anyway") return { hostname, zone };
  }
}

async function pickDatabase(ctx: Ctx, accountId: string, workerName: string): Promise<{ name: string; id: string | null }> {
  if (ctx.cfg.hub?.d1) return { name: ctx.cfg.hub.d1.name, id: ctx.cfg.hub.d1.id };
  const existing = (await listD1(ctx.root, accountId)).filter((d) => /phonepilot|esp-auto/.test(d.name));
  if (!existing.length) return { name: workerName, id: null };
  const pick = guard(await p.select({
    message: "Which database should the hub use?",
    options: [
      { value: NEW_DB, label: `A new one called "${workerName}"`, hint: "fresh start" },
      ...existing.map((d) => ({ value: d.uuid, label: `Keep using "${d.name}"`, hint: "your phones, Keyboards and tasks stay" })),
    ],
  }));
  if (pick === NEW_DB) return { name: workerName, id: null };
  const d = existing.find((x) => x.uuid === pick)!;
  return { name: d.name, id: d.uuid };
}

async function setUpAccess(ctx: Ctx, accountId: string, hostname: string, emails: string[], workerName: string): Promise<{ teamDomain: string; aud: string; ids: string[] }> {
  let org = await spin("Checking Cloudflare Access", () => accessOrg(accountId), (o) => (o ? `Access team: ${o.auth_domain}` : "No Access team yet"));
  if (!org) {
    p.note(
      `Cloudflare Access puts a sign-in page in front of your website (free for up to 50 people).\nIt needs a team name once per account; your sign-in page will be ${code("<team>.cloudflareaccess.com")}.`,
      "Sign-in page",
    );
    for (;;) {
      const team = guard(await p.text({
        message: "Team name",
        placeholder: workerName,
        defaultValue: workerName,
        validate: (v) => (validLabel((v || workerName).toLowerCase()) ? undefined : "Letters, digits and hyphens only"),
      })).toLowerCase() || workerName;
      try {
        const domain = await spin("Creating your Access team", () => createAccessOrg(accountId, team), (d) => `Access team: ${d}`);
        org = { auth_domain: domain };
        break;
      } catch (e) {
        const again = guard(await p.select({
          message: `That didn't work${e instanceof UserError && e.hint ? `: ${e.hint.split("\n").pop()}` : "."} Zero Trust may need its free plan chosen once in the dashboard (${link("https://one.dash.cloudflare.com/")}).`,
          options: [{ value: "retry", label: "Try again" }, { value: "stop", label: "Stop here" }],
        }));
        if (again === "stop") throw e;
      }
    }
  }
  await spin("Turning on sign-in by emailed code", () => ensureOneTimePin(accountId), "Sign-in by emailed one-time code: on");
  const { aud, ids } = await spin(`Protecting ${hostname}`, () => upsertAccess(accountId, hostname, emails, workerName), `Website protected: only ${emails.join(", ")} can sign in`);
  return { teamDomain: org.auth_domain, aud, ids };
}

/** Polls the hub until it answers like itself (a JSON 401 from /app/status), allowing time for a new certificate. */
async function waitForHub(url: string): Promise<boolean> {
  const s = p.spinner();
  s.start(`Waiting for ${url} to answer (a new domain's certificate can take a minute)`);
  const until = Date.now() + 150_000;
  while (Date.now() < until) {
    try {
      const r = await fetch(`${url}/app/status`, { redirect: "manual", signal: AbortSignal.timeout(8000) });
      if ((r.status === 401 || r.status === 200) && (r.headers.get("content-type") ?? "").includes("json")) {
        s.stop(`${url} is up`);
        return true;
      }
    } catch {
      // not yet
    }
    await sleep(4000);
  }
  s.error(`${url} isn't answering yet. It may need a few more minutes; check with \`phonepilot status\`.`);
  return false;
}

/** Builds the website and uploads the Worker. Returns the URLs wrangler reports. */
export async function deploy(ctx: Ctx, secrets?: Record<string, string>): Promise<string[]> {
  const { root, cfg } = ctx;
  const accountId = cfg.cloudflare!.accountId;
  writeDeployConfig(root, cfg);
  await streamed("Applying database migrations", (onLine) => wrangler(root, accountId, ["d1", "migrations", "apply", "DB", "--remote", "-c", DEPLOY_CONFIG], { onLine }), "Database is up to date");
  await streamed("Building the website", (onLine) => pnpm(root, ["--filter", "@phonepilot/web", "build"], { onLine }), "Website built");
  // The Keyboard firmware rides along as static files, for the website's "Set up over USB" flasher.
  try {
    await spin("Adding the Keyboard firmware", () => stageFirmware(join(root, "web", "dist", "firmware"), VERSION), (f) => `Keyboard firmware ${f.version} (from ${f.from})`);
  } catch (e) {
    p.log.warn(`The website won't offer to install Keyboard firmware: ${e instanceof Error ? e.message : String(e)}`);
  }
  const args = ["deploy", "-c", DEPLOY_CONFIG];
  const r = secrets
    ? await withSecretsFile(secrets, (file) => streamed("Uploading the hub to Cloudflare", (onLine) => wrangler(root, accountId, [...args, "--secrets-file", file], { onLine }), "Hub deployed"))
    : await streamed("Uploading the hub to Cloudflare", (onLine) => wrangler(root, accountId, args, { onLine }), "Hub deployed");
  return deployedUrls(r.stdout + r.stderr);
}

export async function setupHub(ctx: Ctx): Promise<void> {
  const { root, cfg } = ctx;
  const who = await signIn(root);
  const account = await pickAccount(ctx, who.accounts);
  cfg.cloudflare = { accountId: account.id, accountName: account.name };

  const { hostname, zone } = await pickHostname(ctx, account.id);
  const workerName = guard(await p.text({
    message: "Name for the Worker (shown in your Cloudflare dashboard)",
    placeholder: cfg.hub?.workerName ?? "phonepilot",
    defaultValue: cfg.hub?.workerName ?? "phonepilot",
    validate: (v) => (validWorkerName(v || cfg.hub?.workerName || "phonepilot") ? undefined : "Lowercase letters, digits and hyphens"),
  })) || cfg.hub?.workerName || "phonepilot";
  const emailText = guard(await p.text({
    message: "Who may sign in to the website? (emails, comma-separated)",
    placeholder: cfg.access?.emails.join(", ") ?? who.email ?? "you@example.com",
    defaultValue: cfg.access?.emails.join(", ") ?? who.email ?? "",
    validate: (v) => {
      const list = (v || cfg.access?.emails.join(", ") || who.email || "").split(",").map((s) => s.trim()).filter(Boolean);
      return list.length && list.every((s) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(s)) ? undefined : "One or more email addresses";
    },
  }));
  const emails = emailText.split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
  const db = await pickDatabase(ctx, account.id, workerName);
  const bucket = cfg.hub?.r2Bucket ?? `${workerName}-frames`;

  p.note(
    [
      `${pc.dim("Website ")}  ${hostname ? link(`https://${hostname}`) : `${workerName}.<your-subdomain>.workers.dev`}`,
      `${pc.dim("Sign-in ")}  ${emails.join(", ")}`,
      `${pc.dim("Worker  ")}  ${workerName}  ${pc.dim(`(${account.name})`)}`,
      `${pc.dim("Database")}  D1 ${db.name}${db.id ? "" : pc.dim(" (new)")}`,
      `${pc.dim("Frames  ")}  R2 ${bucket}`,
    ].join("\n"),
    "Your hub",
  );
  if (!guard(await p.confirm({ message: "Set it up?", initialValue: true }))) throw new UserError("Stopped before changing anything.");

  const dbId = db.id ?? (await spin(`Creating the database "${db.name}"`, () => ensureD1(root, account.id, db.name), `Database "${db.name}" ready`));
  for (;;) {
    try {
      await spin(`Creating the storage bucket "${bucket}"`, () => ensureR2(root, account.id, bucket), `Bucket "${bucket}" ready`);
      break;
    } catch (e) {
      if (!(e instanceof UserError) || !e.hint) throw e;
      p.log.warn(e.hint);
      if (guard(await p.select({ message: "Ready?", options: [{ value: "retry", label: "I turned it on. Try again" }, { value: "stop", label: "Stop here" }] })) === "stop") throw e;
    }
  }

  cfg.hub = { workerName, hostname, zone, url: hostname ? `https://${hostname}` : cfg.hub?.url, d1: { name: db.name, id: dbId }, r2Bucket: bucket, workflowName: `${workerName}-recipe-run` };
  if (!hostname && cfg.hub.url && !cfg.hub.url.endsWith(".workers.dev")) delete cfg.hub.url;
  saveConfig(root, cfg);

  // Access first when the address is known, so the website is never up without its sign-in page.
  if (hostname) {
    const a = await setUpAccess(ctx, account.id, hostname, emails, workerName);
    cfg.access = { teamDomain: a.teamDomain, aud: [a.aud], emails, appIds: a.ids };
    saveConfig(root, cfg);
  }

  if (cfg.hub.url) {
    const live = await liveRuns(root, account.id, (writeDeployConfig(root, cfg), DEPLOY_CONFIG)).catch(() => null);
    if (live) {
      const go = guard(await p.confirm({ message: `${live} AI task${live === 1 ? " is" : "s are"} running. Deploying restarts the hub and stops ${live === 1 ? "it" : "them"}. Deploy anyway?`, initialValue: false }));
      if (!go) throw new UserError("Stopped so the running tasks can finish. Run `phonepilot deploy` later.");
    }
  }

  const token = readToken() ?? randomBytes(32).toString("base64url");
  writeToken(token);
  const secrets: Record<string, string> = { INTERNAL_TOKEN: token };
  if (cfg.access) Object.assign(secrets, { ACCESS_TEAM_DOMAIN: cfg.access.teamDomain, ACCESS_AUD: cfg.access.aud.join(",") });
  const urls = await deploy(ctx, secrets);

  if (!hostname) {
    const url = urls.find((u) => u.endsWith(".workers.dev"));
    if (!url) throw new UserError("The hub deployed, but wrangler didn't print its workers.dev address.", "Check the Workers page in your Cloudflare dashboard.");
    const host = new URL(url).hostname;
    cfg.hub.url = url;
    saveConfig(root, cfg);
    const a = await setUpAccess(ctx, account.id, host, emails, workerName);
    cfg.access = { teamDomain: a.teamDomain, aud: [a.aud], emails, appIds: a.ids };
    saveConfig(root, cfg);
    // HUB_BASE_URL and the Access secrets now that the address is known.
    await deploy(ctx, { ACCESS_TEAM_DOMAIN: a.teamDomain, ACCESS_AUD: a.aud });
  }

  const url = hubUrl(cfg)!;
  await waitForHub(url);
  p.log.success(`Hub ready at ${link(url)}  ${pc.dim("(sign in with an emailed code)")}`);
}

/** `phonepilot deploy`: the saved settings, after checking nothing is mid-task. */
export async function redeploy(ctx: Ctx, opts: { force?: boolean } = {}): Promise<void> {
  const { root, cfg } = ctx;
  if (!cfg.hub || !cfg.cloudflare) throw new UserError("No hub set up yet.", "Run `phonepilot setup` first.");
  if (!opts.force) {
    writeDeployConfig(root, cfg);
    const live = await spin("Checking for running AI tasks", () => liveRuns(root, cfg.cloudflare!.accountId, DEPLOY_CONFIG), (n) => (n === null ? "Couldn't check for running tasks" : n ? `${n} running` : "No tasks running"));
    if (live) {
      const go = guard(await p.confirm({ message: `Deploying restarts the hub and stops ${live} running task${live === 1 ? "" : "s"}. Deploy anyway?`, initialValue: false }));
      if (!go) return;
    }
  }
  const secrets = readToken() ? undefined : (() => {
    const t = randomBytes(32).toString("base64url");
    writeToken(t);
    return { INTERNAL_TOKEN: t };
  })();
  await deploy(ctx, secrets);
  const url = hubUrl(cfg);
  if (url) await waitForHub(url);
}
