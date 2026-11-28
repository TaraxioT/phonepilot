#!/usr/bin/env node
// Live smoke test of the phones-first Worker (node ≥ 18, no dependencies). Read-only except for one throwaway phone that
// it creates and deletes, and (when a Clicker is online) attach / Use it here / detach of that phone, after which the
// Clicker's previous phone is served again. Prints a markdown table and exits 1 if any check failed.
//
//   INTERNAL_TOKEN=… node cloud/scripts/smoke-live.mjs
//
// The hub: HUB_BASE_URL (e.g. HUB_BASE_URL=https://phonepilot.example.com), else hub.url / hub.hostname in the repo's
// phonepilot.config.json (written by `npx phonepilot`).
//
// INTERNAL_TOKEN and the throwaway phone's token are never printed (every output cell is redacted).
// Note: attaching the throwaway phone (an "Android phone" until it says hello) makes the Clicker serve it, so a Clicker
// serving an iPhone switches to touch mode and back; don't run it while a task is running.
import { readFileSync } from "node:fs";
import { hubOrigin, isRefused, markdownTable, pairPageUrl, pickClicker, redact, tally } from "./smoke-lib.mjs";

function readConfig() {
  const path = new URL("../../phonepilot.config.json", import.meta.url);
  let text;
  try { text = readFileSync(path, "utf8"); } catch { return null; }
  try { return JSON.parse(text); } catch (e) { throw new Error(`phonepilot.config.json isn't valid JSON: ${e.message}`); }
}

let ORIGIN;
try {
  ORIGIN = hubOrigin(process.env, readConfig());
} catch (e) {
  console.error(e.message);
  process.exit(2);
}
const INTERNAL_TOKEN = process.env.INTERNAL_TOKEN ?? "";
if (!INTERNAL_TOKEN) {
  console.error("INTERNAL_TOKEN is not set");
  process.exit(2);
}

const rows = [];
const secrets = [INTERNAL_TOKEN];
const record = (check, expected, got, pass) => rows.push({ check, expected, got: redact(got, secrets), pass });

async function call(path, { method = "GET", token, body, redirect = "manual" } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const res = await fetch(`${ORIGIN}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), redirect });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = null; }
  return { status: res.status, json, text };
}
const internal = (path, opts = {}) => call(path, { ...opts, token: INTERNAL_TOKEN });
const brief = (r) => `${r.status}${r.json?.error ? ` ${r.json.error}` : ""}`;

async function main() {
  // 1. Add a throwaway phone.
  const created = await internal("/internal/phones", { method: "POST", body: { name: "Smoke test phone" } });
  const phone = created.json;
  const createdOk = created.status === 201 && typeof phone?.phoneId === "string" && typeof phone?.phoneToken === "string"
    && String(phone?.pairingLink).includes("/pair#p=");
  if (phone?.phoneToken) secrets.push(phone.phoneToken);
  record("add phone (POST /internal/phones)", "201 + pairing link #p=…&t=…", createdOk ? `201 ${phone.phoneId}` : brief(created), createdOk);
  if (!createdOk) return;
  const token = phone.phoneToken;
  const phoneId = phone.phoneId;

  try {
    // 2. The pairing link's page is public.
    const pair = await call(new URL(pairPageUrl(phone.pairingLink)).pathname);
    record("pairing link /pair page, no auth", "200", String(pair.status), pair.status === 200);

    // 3. /app/status with the phone token.
    const st = await call("/app/status", { token });
    const stOk = st.status === 200 && st.json?.you === phoneId && st.json?.clicker === null && st.json?.rigId === `phone:${phoneId}`;
    record("/app/status with the phone token", `200, you = ${phoneId}, clicker null`,
      st.status === 200 ? `200, you = ${st.json?.you}, clicker ${JSON.stringify(st.json?.clicker)}` : brief(st), stOk);

    // 4. Setup progress shows up in RigStatus.
    const sp = await call("/app/setup-progress", { method: "POST", token, body: { step: "screen", state: "done", detail: "smoke test" } });
    const st2 = await call("/app/status", { token });
    const step = st2.json?.phones?.find((p) => p.id === phoneId)?.setup?.screen;
    record("/app/setup-progress → RigStatus.phones[].setup", "204, then setup.screen = done",
      `${sp.status}, then setup.screen = ${step?.state ?? "missing"}`, sp.status === 204 && step?.state === "done");

    // 5. Attach / Use it here / detach against the first online Clicker, then restore its previous phone.
    const clickers = await internal("/internal/clickers");
    const clicker = clickers.status === 200 ? pickClicker(clickers.json) : null;
    record("GET /internal/clickers", "200", clicker ? `200, online Clicker: ${clicker.name}` : brief(clickers), clickers.status === 200);
    if (!clicker) {
      for (const c of ["attach", "use it here", "detach", "restore the Clicker's phone"]) record(c, "200", "skipped: no Clicker online", "skipped");
    } else {
      const previous = clicker.activePhoneId;
      const at = await internal(`/internal/phones/${phoneId}/attach`, { method: "POST", body: { clickerId: clicker.id } });
      record("attach (POST /internal/phones/:id/attach)", "200, clicker.state pending|here",
        at.status === 200 ? `200, ${at.json?.clicker?.state}` : brief(at), at.status === 200 && ["pending", "here"].includes(at.json?.clicker?.state));
      const use = await internal(`/internal/phones/${phoneId}/use-clicker`, { method: "POST" });
      record("use it here (POST /internal/phones/:id/use-clicker)", "200, clicker.state pending|here",
        use.status === 200 ? `200, ${use.json?.clicker?.state}` : brief(use), use.status === 200 && ["pending", "here"].includes(use.json?.clicker?.state));
      const det = await internal(`/internal/phones/${phoneId}/detach`, { method: "POST" });
      record("detach (POST /internal/phones/:id/detach)", "200, clicker.state none",
        det.status === 200 ? `200, ${det.json?.clicker?.state}` : brief(det), det.status === 200 && det.json?.clicker?.state === "none");
      if (previous) {
        const back = await internal(`/internal/phones/${previous}/use-clicker`, { method: "POST" });
        record("restore the Clicker's phone (use-clicker)", "200", brief(back), back.status === 200);
      } else {
        record("restore the Clicker's phone", "none to restore", "it served no phone before", "skipped");
      }
    }

    // 6. A task for a phone without a Clicker is refused.
    const run = await internal("/internal/runs", { method: "POST", body: { phoneId, prompt: "Smoke test: do nothing" } });
    record("POST /internal/runs, phone without a Clicker", "409 needs_clicker", brief(run), run.status === 409 && run.json?.error === "needs_clicker");

    // 7. Public pages.
    for (const path of ["/pair", "/.well-known/assetlinks.json", "/.well-known/apple-app-site-association"]) {
      const r = await call(path);
      record(`GET ${path}, no auth`, "200", String(r.status), r.status === 200);
    }

    // 8. /api/* without Access is refused.
    const anon = await call("/api/phones");
    record("GET /api/phones without auth", "401 / 403 / 302", String(anon.status), isRefused(anon.status));
  } finally {
    // 9. Delete the throwaway phone; its token stops working.
    const del = await internal(`/internal/phones/${phoneId}`, { method: "DELETE" });
    record("delete the phone (DELETE /internal/phones/:id)", "204", brief(del), del.status === 204);
    const after = await call("/app/status", { token });
    record("/app/status with the deleted phone's token", "401", brief(after), after.status === 401);
  }
}

try {
  await main();
} catch (e) {
  record("smoke test ran to the end", "no exception", e instanceof Error ? e.message : String(e), false);
}
const t = tally(rows);
console.log(`## Live smoke test: ${ORIGIN}\n`);
console.log(markdownTable(rows));
console.log(`\n${t.passed} passed, ${t.failed} failed, ${t.skipped} skipped`);
process.exit(t.ok ? 0 : 1);
