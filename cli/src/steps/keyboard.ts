// The Phonepilot Keyboard: an ESP32-S3 board that the phone sees as a Bluetooth keyboard and mouse.
import { readdirSync } from "node:fs";
import { platform } from "node:os";
import { join } from "node:path";
import { hubUrl } from "../config.ts";
import { run } from "../exec.ts";
import { findPio, installPlan, managedDir } from "../pio.ts";
import { spin, streamed } from "../tasks.ts";
import { code, guard, link, p, pc, UserError } from "../ui.ts";
import type { Ctx } from "./hub.ts";

const BOARDS = [
  { value: "s3_4mb", label: "01Space ESP32-S3 0.42\" OLED", hint: "4 MB flash, tiny screen: the reference Keyboard" },
  { value: "s3", label: "ESP32-S3 DevKitC N16R8", hint: "16 MB flash, no screen; its RGB LED shows the state" },
];

export function serialPorts(): string[] {
  const mac = platform() === "darwin";
  const pattern = mac ? /^cu\.(usbmodem|usbserial|wchusbserial|SLAB_USBtoUART)/ : /^tty(ACM|USB)\d+$/;
  try {
    return readdirSync("/dev").filter((d) => pattern.test(d)).map((d) => `/dev/${d}`).sort();
  } catch {
    return [];
  }
}

async function ensurePio(): Promise<string> {
  const { best, all } = await spin("Looking for PlatformIO", findPio, (r) => (r.best ? `PlatformIO ${r.best.version} on Python ${r.best.python}: ${r.best.path}` : "No PlatformIO here can build the ESP32 firmware"));
  if (best) return best.path;
  const unsupported = all.filter((x) => !x.ok);
  if (unsupported.length) {
    p.log.warn(`Found PlatformIO, but none that can build it: ${unsupported.map((x) => `${x.path} (${x.why})`).join("; ")}.`);
  }
  const plan = installPlan();
  if (!plan) {
    throw new UserError("PlatformIO 6.2.0 on Python 3.10–3.14 is needed to build the firmware.", "Install uv (https://docs.astral.sh/uv/), then run `phonepilot keyboard` again: Phonepilot sets PlatformIO up with it.");
  }
  const ok = guard(await p.confirm({ message: `Set up PlatformIO for Phonepilot in ${managedDir()}? (${code(plan.label)})`, initialValue: true }));
  if (!ok) throw new UserError("PlatformIO is needed to build the firmware.");
  for (const [cmd, args] of plan.steps) await streamed("Setting up PlatformIO", (onLine) => run(cmd, args, { onLine }), "PlatformIO ready");
  const now = await findPio();
  if (!now.best) throw new UserError("PlatformIO was set up but can't be found.", managedDir());
  return now.best.path;
}

async function pickPort(): Promise<string> {
  for (;;) {
    const ports = serialPorts();
    if (ports.length === 1) {
      if (guard(await p.confirm({ message: `Flash the board on ${pc.bold(ports[0]!)}?`, initialValue: true }))) return ports[0]!;
    }
    const pick = guard(await p.select({
      message: ports.length ? "Which port is the board on?" : "Plug the board in with a USB data cable (on the board's USB port, not UART if it has two).",
      options: [
        ...ports.map((port) => ({ value: port, label: port })),
        { value: "__rescan", label: ports.length ? "Look again" : "It's plugged in. Look again" },
      ],
    }));
    if (pick !== "__rescan") return pick;
  }
}

export async function setupKeyboard(ctx: Ctx): Promise<void> {
  p.note(
    [
      "The Keyboard is an ESP32-S3 board (about $10) that your phone pairs with as a",
      "Bluetooth keyboard and mouse. It's how you, and the AI, tap and type on the phone.",
      "",
      `Wi-Fi and your hub address are set later from the website, over the same USB cable.`,
    ].join("\n"),
    "Phonepilot Keyboard",
  );
  const env = guard(await p.select({ message: "Which board do you have?", options: BOARDS }));
  const pio = await ensurePio();
  const port = await pickPort();
  await streamed(
    "Building and flashing the firmware (the first build downloads the ESP32 toolchain, a few minutes)",
    (onLine) => run(pio, ["run", "-e", env, "-t", "upload", "--upload-port", port], { cwd: join(ctx.root, "firmware"), onLine }),
    `Firmware flashed on ${port}`,
  );
  const url = hubUrl(ctx.cfg);
  p.note(
    [
      `1. Open ${url ? link(url) : "your hub's website"} in Chrome or Edge on this computer.`,
      `2. ${pc.bold("Add phone")}, then ${pc.bold("Attach Phonepilot Keyboard")} → ${pc.bold("Set up over USB")}.`,
      "3. Pick the board's port, enter your Wi-Fi, and the website does the rest.",
      "",
      pc.dim("If the board doesn't show up: press RESET once, or hold BOOT while plugging it in and flash again."),
    ].join("\n"),
    "Next: give it Wi-Fi",
  );
}
