// Pure helpers for smoke-live.mjs (no I/O), unit-tested in cloud/test/scripts/smoke-lib.test.ts.

/** The public /pair page of a pairing link, without its fragment (the token lives in the fragment and is never sent). */
export function pairPageUrl(pairingLink) {
  const u = new URL(pairingLink);
  return `${u.origin}${u.pathname}`;
}

/** /api/* without Cloudflare Access must be refused: 401/403 from the Worker, or Access's 302 to its login page. */
export function isRefused(status) {
  return status === 401 || status === 403 || status === 302;
}

/** The first online Clicker of a ClickerListResponse, or null. */
export function pickClicker(list) {
  return (list?.clickers ?? []).find((c) => c && c.online === true) ?? null;
}

/** Replaces every secret (non-empty) in `text` with "***", so tokens never reach the output. */
export function redact(text, secrets) {
  let out = String(text);
  for (const s of secrets) if (s) out = out.split(s).join("***");
  return out;
}

const cell = (v) => String(v).replace(/\|/g, "\\|").replace(/\r?\n/g, " ");

/** Rows {check, expected, got, pass: true | false | "skipped"} as a markdown table. */
export function markdownTable(rows) {
  const lines = ["| check | expected | got | pass |", "|---|---|---|---|"];
  for (const r of rows) {
    const pass = r.pass === "skipped" ? "skipped" : r.pass ? "yes" : "**NO**";
    lines.push(`| ${cell(r.check)} | ${cell(r.expected)} | ${cell(r.got)} | ${pass} |`);
  }
  return lines.join("\n");
}

/** Counts; the run fails when any row failed (skipped rows don't fail it). */
export function tally(rows) {
  const passed = rows.filter((r) => r.pass === true).length;
  const skipped = rows.filter((r) => r.pass === "skipped").length;
  const failed = rows.length - passed - skipped;
  return { passed, failed, skipped, ok: failed === 0 };
}

const NO_HUB = "No hub to test. Set HUB_BASE_URL (e.g. HUB_BASE_URL=https://phonepilot.example.com), or run `npx phonepilot` "
  + "so phonepilot.config.json at the repo root names your hub (hub.url or hub.hostname).";

/** Normalises the hub URL to its origin (no path, no trailing slash): https, or http for a local `wrangler dev`. Throws otherwise. */
export function normaliseOrigin(raw) {
  if (!raw) throw new Error(NO_HUB);
  const u = new URL(raw);
  const local = u.hostname === "localhost" || u.hostname === "127.0.0.1";
  if (u.protocol !== "https:" && !(local && u.protocol === "http:")) throw new Error("The hub URL must be https:// (http:// only for localhost)");
  return u.origin;
}

/**
 * Which hub to test: HUB_BASE_URL from the environment, else phonepilot.config.json's hub.url, else
 * https://<hub.hostname>. `config` is the parsed file or null when there is none. Throws a how-to-fix error when neither
 * names a hub.
 */
export function hubOrigin(env, config) {
  const fromEnv = env?.HUB_BASE_URL?.trim();
  if (fromEnv) return normaliseOrigin(fromEnv);
  const hub = config?.hub;
  if (typeof hub?.url === "string" && hub.url.trim()) return normaliseOrigin(hub.url.trim());
  if (typeof hub?.hostname === "string" && hub.hostname.trim()) return normaliseOrigin(`https://${hub.hostname.trim()}`);
  throw new Error(NO_HUB);
}
