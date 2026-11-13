#!/usr/bin/env node
// S4 soak: N tap commands through the hub's internal API while BLE is connected.
// Reports lost commands, round-trip percentiles (hub POST → bridge ack) and device durMs; with --page, also counts
// the pointerdowns the phone's browser saw (HID-level loss). Heap is sampled separately from the serial log.
// Usage: soak.mjs --hub URL --rig RIG --token INTERNAL_TOKEN [--n 1000] [--hold 60] [--page URL] [--out file.json]
import { parseArgs } from "node:util";
import { writeFileSync } from "node:fs";

const { values: o } = parseArgs({ options: {
  hub: { type: "string" }, rig: { type: "string" }, token: { type: "string" }, n: { type: "string", default: "1000" },
  hold: { type: "string", default: "60" }, page: { type: "string" }, out: { type: "string" }, x: { type: "string", default: "0.5" },
  y: { type: "string", default: "0.3" } } });
const N = Number(o.n);
const pct = (a, p) => { const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor((s.length * p) / 100))]; };
if (o.page) await fetch(`${o.page}/reset`, { method: "POST" });
const rtts = [], durs = [], errors = {};
const t0 = Date.now();
for (let i = 0; i < N; i++) {
  const s = performance.now();
  let body, http = 0;
  try {
    const r = await fetch(`${o.hub}/internal/rigs/${o.rig}/commands`, { method: "POST",
      headers: { authorization: `Bearer ${o.token}`, "content-type": "application/json" },
      body: JSON.stringify({ cmd: { op: "tap", x: Number(o.x), y: Number(o.y), holdMs: Number(o.hold) } }) });
    http = r.status; body = await r.json();
  } catch (e) { body = { error: String(e) }; }
  const rtt = performance.now() - s;
  if (body?.t === "ack" && body.ok) { rtts.push(rtt); durs.push(body.durMs); }
  else { const k = body?.err ?? body?.error ?? `http_${http}`; errors[k] = (errors[k] ?? 0) + 1; }
  if ((i + 1) % 100 === 0) process.stderr.write(`${i + 1}/${N} ok=${rtts.length} p95=${pct(rtts, 95)?.toFixed(0)}ms\n`);
}
const res = { n: N, holdMs: Number(o.hold), ok: rtts.length, lost: N - rtts.length, errors, seconds: (Date.now() - t0) / 1000,
  rttMs: { p50: pct(rtts, 50), p95: pct(rtts, 95), p99: pct(rtts, 99), max: Math.max(...rtts) },
  overheadMs: { p50: pct(rtts.map((r, i) => r - durs[i]), 50), p95: pct(rtts.map((r, i) => r - durs[i]), 95) },
  durMs: { p50: pct(durs, 50), p95: pct(durs, 95), max: Math.max(...durs) } };
if (o.page) {
  await new Promise((r) => setTimeout(r, 2000));
  const ev = await (await fetch(`${o.page}/events`)).json();
  res.pageDowns = ev.filter((e) => e.type === "pointerdown").length;
  res.pageUps = ev.filter((e) => e.type === "pointerup").length;
}
console.log(JSON.stringify(res, null, 1));
if (o.out) writeFileSync(o.out, JSON.stringify(res, null, 1));
