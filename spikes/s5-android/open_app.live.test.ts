// Spike S5: run packages/core performAction (open_app) on a real phone. Commands go to the board over serial
// (serial_bridge.py, the board has no Wi-Fi in this bench); frames come from a local `wrangler dev` hub.
// Run: packages/core/node_modules/.bin/vitest run --root spikes/s5-android   (env: S5_APP, S5_OUT)
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { writeFileSync } from "node:fs";
import { test } from "vitest";
import type { Frame, HubClient } from "@phonepilot/contracts";
import { performAction } from "../../packages/core/src/performAction.ts";

const HUB = process.env.S5_HUB ?? "http://127.0.0.1:8787";
const RIG = process.env.S5_RIG ?? "rig_android_local";
const TOKEN = process.env.S5_INTERNAL_TOKEN ?? "it_local";
const OUT = process.env.S5_OUT; // directory for frame JPEGs (never commit them: private screen content)
const APP = process.env.S5_APP ?? "Calculator";

test(`open_app ${APP} on the phone`, async () => {
  const py = spawn("python3", ["serial_bridge.py"], { cwd: import.meta.dirname, stdio: ["pipe", "pipe", "inherit"] });
  const lines = createInterface({ input: py.stdout });
  const waiting: ((s: string) => void)[] = [];
  lines.on("line", (s) => waiting.shift()?.(s));
  const next = () => new Promise<string>((r) => waiting.push(r));
  await next(); // ready

  const t0 = Date.now();
  const log = (s: string) => console.log(`${String(Date.now() - t0).padStart(6)} ms  ${s}`);
  let n = 0;
  const hub: HubClient = {
    async sendCommand({ cmd }) {
      const p = next();
      py.stdin.write(JSON.stringify(cmd) + "\n");
      const { ack, rtt, error } = JSON.parse(await p);
      log(`cmd ${JSON.stringify(cmd)} → ok=${ack.ok} ${rtt ?? "-"} ms ${error ?? ""}`);
      return ack;
    },
    async getFrame(opts) {
      const s = Date.now();
      const r = await fetch(`${HUB}/internal/rigs/${RIG}/frame`, {
        method: "POST", headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
        body: JSON.stringify({ ocr: opts.ocr ?? true }),
      });
      if (!r.ok) throw new Error(`frame HTTP ${r.status}: ${await r.text()}`);
      const { frame, jpegB64 } = (await r.json()) as { frame: Frame; jpegB64: string };
      n++;
      if (OUT) writeFileSync(`${OUT}/openapp${n}.jpg`, Buffer.from(jpegB64, "base64"));
      log(`frame #${n} ${frame.w}x${frame.h} ${Date.now() - s} ms ocr=${frame.ocr.length} ` +
        JSON.stringify(frame.ocr.map((b) => `${b.text}@${b.x.toFixed(2)},${b.y.toFixed(2)}`).slice(0, 14)));
      return frame;
    },
    async setClipboard(text) {
      const r = await fetch(`${HUB}/internal/rigs/${RIG}/clipboard`, {
        method: "POST", headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
        body: JSON.stringify({ text }),
      });
      if (!r.ok) throw new Error(`clipboard HTTP ${r.status}`);
    },
  };
  const res = await performAction({ op: "open_app", name: APP }, {
    hub, platform: "android", pointerMode: "touch",
    sleep: (ms) => { log(`sleep ${ms}`); return new Promise((r) => setTimeout(r, ms)); },
  });
  log(`result ${JSON.stringify({ ...res, frame: undefined })}`);
  py.stdin.end();
}, 120_000);
