// Fake ESP32 bridge: acks every command, dedupes the last 32 ids, logs executions as JSON lines.
// By default ("realtime") the ack waits for the gesture's own duration, like the real bridge.
// CLI: sim-bridge --url wss://… --rig ID --token T [--fail-rate 0.1] [--latency 40] [--mode touch] [--no-realtime]
import { parseArgs } from "node:util";
import { AckError, BridgeHello, CmdEnvelope, type DeviceCommand, DeviceAck, PointerMode } from "@phonepilot/contracts";
import type { WebSocket } from "ws";
import { connect, isMain, sleep } from "./connect.js";

export interface FakeBridgeOptions {
  url: string;
  rig: string;
  token: string;
  failRate?: number;
  latencyMs?: number;
  mode?: PointerMode;
  /** Wait holdMs / durationMs / text.length × charDelayMs before acking (default true). */
  realtime?: boolean;
  random?: () => number;
  log?: (line: string) => void;
}

export interface FakeBridge {
  ws: WebSocket;
  executed: CmdEnvelope[];
  close(): Promise<void>;
}

const DEDUPE = 32;

/** How long the real bridge spends executing a command. */
export function expectedDurationMs(cmd: DeviceCommand): number {
  switch (cmd.op) {
    case "tap": case "long_press": return cmd.holdMs;
    case "swipe": return cmd.durationMs;
    case "type": return cmd.text.length * cmd.charDelayMs;
    default: return 0;
  }
}
const FAIL_ERRORS = AckError.options.filter((e) => e !== "bad_command");

export async function startFakeBridge(o: FakeBridgeOptions): Promise<FakeBridge> {
  const log = o.log ?? ((l: string) => process.stdout.write(`${l}\n`));
  const random = o.random ?? Math.random;
  const ws = await connect(o.url, "bridge", o.rig, o.token);
  const executed: CmdEnvelope[] = [];
  // Insertion-ordered (oldest first). Holds the ack promise from the moment a command starts, so a duplicate
  // arriving mid-gesture waits for the same ack instead of executing again.
  const recent = new Map<string, Promise<DeviceAck>>();

  const send = (msg: unknown) => ws.send(JSON.stringify(msg));
  send(BridgeHello.parse({ t: "hello", role: "bridge", fw: "sim-0.1.0", rigId: o.rig, mac: "00:00:00:00:00:00",
    mode: o.mode ?? "touch", bleConnected: true, freeHeap: 200_000 }));
  const ping = setInterval(() => ws.send("ping"), 20_000);

  ws.on("message", async (data, isBinary) => {
    if (isBinary) return;
    const text = data.toString();
    if (text === "pong") return;
    let raw: unknown;
    try { raw = JSON.parse(text); } catch { log(JSON.stringify({ warn: "non_json", text })); return; }
    const id = typeof raw === "object" && raw && "id" in raw && typeof raw.id === "string" ? raw.id : undefined;
    const parsed = CmdEnvelope.safeParse(raw);
    if (!parsed.success) {
      log(JSON.stringify({ warn: "bad_command", id, issues: parsed.error.issues.map((i) => i.message) }));
      if (id) send(DeviceAck.parse({ t: "ack", id, ok: false, err: "bad_command", durMs: 0 }));
      return;
    }
    const env = parsed.data;
    const prior = recent.get(env.id);
    if (prior) { send(await prior); return; } // duplicate: re-ack without executing

    const run = (async () => {
      const started = Date.now();
      const wait = (o.latencyMs ?? 0) + (o.realtime === false ? 0 : expectedDurationMs(env.cmd));
      if (wait) await sleep(wait);
      const fail = random() < (o.failRate ?? 0);
      const ack = DeviceAck.parse(fail
        ? { t: "ack", id: env.id, ok: false, err: FAIL_ERRORS[Math.floor(random() * FAIL_ERRORS.length)] ?? "internal", durMs: Date.now() - started }
        : { t: "ack", id: env.id, ok: true, durMs: Date.now() - started });
      executed.push(env);
      log(JSON.stringify({ ts: started, id: env.id, cmd: env.cmd, ok: ack.ok, err: ack.err }));
      return ack;
    })();
    recent.set(env.id, run);
    if (recent.size > DEDUPE) recent.delete(recent.keys().next().value!);
    send(await run);
  });

  return {
    ws,
    executed,
    close: () => new Promise<void>((resolve) => {
      clearInterval(ping);
      if (ws.readyState === ws.CLOSED) return resolve();
      ws.once("close", () => resolve());
      ws.close();
    }),
  };
}

if (isMain(import.meta.url)) {
  const { values } = parseArgs({ options: {
    url: { type: "string" }, rig: { type: "string" }, token: { type: "string" },
    "fail-rate": { type: "string" }, latency: { type: "string" }, mode: { type: "string" }, "no-realtime": { type: "boolean" },
  } });
  if (!values.url || !values.rig || !values.token) {
    console.error("usage: sim-bridge --url wss://… --rig ID --token T [--fail-rate 0.1] [--latency 40] [--mode touch|abs_mouse|rel_mouse] [--no-realtime]");
    process.exit(2);
  }
  const bridge = await startFakeBridge({ url: values.url, rig: values.rig, token: values.token,
    failRate: Number(values["fail-rate"] ?? 0), latencyMs: Number(values.latency ?? 0), realtime: !values["no-realtime"],
    mode: values.mode ? PointerMode.parse(values.mode) : undefined });
  bridge.ws.on("close", (code) => { console.error(`closed ${code}`); process.exit(1); });
}
