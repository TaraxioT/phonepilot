#!/usr/bin/env node
// Collects the Keyboard firmware that PlatformIO built (firmware/.pio/build/<env>) into cli/firmware/, with a
// manifest the website's flasher reads (/firmware/manifest.json on the hub). CI runs it before `npm publish`, so the
// npm package carries ready-made images and nobody needs PlatformIO or Python to flash a Keyboard.
//
// The parts and offsets are exactly what `pio run -t upload` writes: bootloader 0x0, partition table 0x8000,
// boot_app0 0xe000 (selects the first app slot), app 0x10000. The settings area (NVS at 0x9000: Wi-Fi, hub key,
// Bluetooth bonds, unlock codes) is never written, so an update keeps them.
//
//   node cli/scripts/firmware-images.mjs [--boot-app0 <path>] [--out <dir>]
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..", "..");
const args = process.argv.slice(2);
const arg = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const out = resolve(arg("--out") ?? join(root, "cli", "firmware"));
const bootApp0 =
  arg("--boot-app0") ??
  [join(homedir(), ".platformio", "packages", "framework-arduinoespressif32", "tools", "partitions", "boot_app0.bin")].find(existsSync);

/** One entry per PlatformIO env the flasher offers; chosen on the board by its detected flash size. */
export const BOARDS = {
  s3_4mb: { name: '01Space ESP32-S3 0.42" OLED (4 MB)', flashSize: "4MB" },
  s3: { name: "ESP32-S3 DevKitC N16R8 (16 MB)", flashSize: "16MB" },
};

const ini = readFileSync(join(root, "firmware", "platformio.ini"), "utf8");
const version = /-DFW_VERSION=\\"([^"\\]+)\\"/.exec(ini)?.[1];
if (!version) throw new Error("FW_VERSION not found in firmware/platformio.ini");
if (!bootApp0 || !existsSync(bootApp0)) throw new Error("boot_app0.bin not found: build once with PlatformIO, or pass --boot-app0 <path>");

rmSync(out, { recursive: true, force: true });
const sha256 = (file) => createHash("sha256").update(readFileSync(file)).digest("hex");
const manifest = { version, flashMode: "dio", flashFreq: "80m", boards: {} };
for (const [env, board] of Object.entries(BOARDS)) {
  const build = join(root, "firmware", ".pio", "build", env);
  const parts = [
    ["bootloader.bin", join(build, "bootloader.bin"), 0x0],
    ["partitions.bin", join(build, "partitions.bin"), 0x8000],
    ["boot_app0.bin", bootApp0, 0xe000],
    ["firmware.bin", join(build, "firmware.bin"), 0x10000],
  ];
  for (const [, file] of parts) if (!existsSync(file)) throw new Error(`${file} is missing: run \`pio run -e ${env}\` in firmware/ first`);
  mkdirSync(join(out, env), { recursive: true });
  manifest.boards[env] = {
    ...board,
    parts: parts.map(([name, file, offset]) => {
      copyFileSync(file, join(out, env, name));
      return { file: `${env}/${name}`, offset, sha256: sha256(file) };
    }),
  };
}
writeFileSync(join(out, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
console.log(`firmware ${version} → ${out}`);
