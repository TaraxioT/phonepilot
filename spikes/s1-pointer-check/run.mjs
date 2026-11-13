#!/usr/bin/env node
// S1 runner: sends commands through the hub's internal API and scores what page.html recorded.
// Usage: run.mjs --hub URL --rig RIG --token INTERNAL_TOKEN --page URL <taps|swipe|type|cmd JSON>
import { parseArgs } from "node:util";

const { values: o, positionals } = parseArgs({
  allowPositionals: true,
  options: { hub: { type: "string" }, rig: { type: "string" }, token: { type: "string" }, page: { type: "string" },
             gap: { type: "string", default: "1200" } },
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function cmd(c) {
  const t0 = performance.now();
  const r = await fetch(`${o.hub}/internal/rigs/${o.rig}/commands`, {
    method: "POST", headers: { authorization: `Bearer ${o.token}`, "content-type": "application/json" }, body: JSON.stringify({ cmd: c }) });
  const body = await r.json();
  return { ...body, http: r.status, rtt: performance.now() - t0 };
}
const reset = () => fetch(`${o.page}/reset`, { method: "POST" });
const events = async () => (await fetch(`${o.page}/events`)).json();
const median = (a) => { const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };

async function taps() {
  const pts = [];
  for (const y of [0.2, 0.28, 0.36, 0.44, 0.52]) for (const x of [0.12, 0.37, 0.62, 0.87]) pts.push({ x, y });
  await reset();
  const acks = [];
  for (const p of pts) { acks.push(await cmd({ op: "tap", x: p.x, y: p.y, holdMs: 60 })); await sleep(Number(o.gap)); }
  await sleep(1500);
  const ev = await events();
  const downs = ev.filter((e) => e.type === "pointerdown");
  const ups = ev.filter((e) => e.type === "pointerup");
  const g = ev.find((e) => e.sw) ?? {};
  const out = { acked: acks.filter((a) => a.ok).length, ackErrors: acks.filter((a) => !a.ok).map((a) => a.err ?? a.error),
                downs: downs.length, ups: ups.length, pointerType: [...new Set(downs.map((d) => d.pt))], screen: [g.sw, g.sh], viewport: [g.iw, g.ih] };
  if (downs.length !== pts.length) { console.log(JSON.stringify({ ...out, note: "tap count mismatch", raw: downs.slice(0, 30) }, null, 1)); return; }
  // Screen-normalized observation = client px / screen CSS size + viewport origin offset (fitted, same for all taps).
  const offX = median(pts.map((p, i) => p.x - downs[i].x / g.sw));
  const offY = median(pts.map((p, i) => p.y - downs[i].y / g.sh));
  const errs = pts.map((p, i) => ({ x: p.x, y: p.y, ex: downs[i].x / g.sw + offX - p.x, ey: downs[i].y / g.sh + offY - p.y }));
  const worst = Math.max(...errs.map((e) => Math.max(Math.abs(e.ex), Math.abs(e.ey))));
  // Free linear fit per axis (scale check): client = a * target + b.
  const fit = (xs, ys) => { const n = xs.length, mx = xs.reduce((s, v) => s + v) / n, my = ys.reduce((s, v) => s + v) / n;
    const a = xs.reduce((s, v, i) => s + (v - mx) * (ys[i] - my), 0) / xs.reduce((s, v) => s + (v - mx) ** 2, 0); return { a, b: my - a * mx }; };
  const fx = fit(pts.map((p) => p.x), downs.map((d) => d.x)), fy = fit(pts.map((p) => p.y), downs.map((d) => d.y));
  const holds = downs.map((d, i) => (ups[i] ? ups[i].t - d.t : null));
  console.log(JSON.stringify({ ...out, viewportOffsetNorm: [offX, offY], worstErrNorm: worst, pass2pct: worst <= 0.02,
    scaleX_pxPerUnit: fx.a, scaleY_pxPerUnit: fy.a, holdMsMedian: median(holds.filter((h) => h != null)),
    ackRttMedian: median(acks.map((a) => a.rtt)), errs: errs.map((e) => [e.x, e.y, +e.ex.toFixed(4), +e.ey.toFixed(4)]) }, null, 1));
}

async function swipe() {
  await reset();
  const a = await cmd({ op: "swipe", x1: 0.23, y1: 0.84, x2: 0.23, y2: 0.62, durationMs: 300, steps: 20 });
  await sleep(2000);
  const ev = await events();
  const moves = ev.filter((e) => e.type === "pointermove");
  const scrolls = ev.filter((e) => e.type === "scroll");
  console.log(JSON.stringify({ ack: a, downs: ev.filter((e) => e.type === "pointerdown").map((d) => [d.x, d.y, d.pt, d.tgt]),
    movesPressed: moves.filter((m) => m.b & 1).length, movesTotal: moves.length, cancels: ev.filter((e) => e.type === "pointercancel").length,
    scrollTop: scrolls.length ? scrolls[scrolls.length - 1].top : 0, scrolled: scrolls.length > 0 }, null, 1));
}

async function type() {
  await reset();
  const text = "Hello, World! 123 ~`!@#$%^&*()_+-=[]{}|;:'\",.<>/?";
  const t = await cmd({ op: "tap", x: 0.72, y: 0.64 });
  await sleep(1200);
  const a = await cmd({ op: "type", text, charDelayMs: 25 });
  await sleep(1500);
  const inputs = (await events()).filter((e) => e.type === "input");
  const got = inputs.length ? inputs[inputs.length - 1].value : null;
  console.log(JSON.stringify({ tapAck: t.ok, typeAck: a, expected: text, got, match: got === text }, null, 1));
}

const which = positionals[0];
if (which === "taps") await taps();
else if (which === "swipe") await swipe();
else if (which === "type") await type();
else if (which === "cmd") console.log(JSON.stringify(await cmd(JSON.parse(positionals[1]))));
else if (which === "events") console.log(JSON.stringify(await events()));
else { console.error("usage: run.mjs … taps|swipe|type|cmd JSON|events"); process.exit(2); }
