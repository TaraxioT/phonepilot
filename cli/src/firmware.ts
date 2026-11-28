// The Keyboard firmware the hub serves at /firmware/ for the website's USB flasher. It comes ready-made inside this
// package (cli/firmware, built in CI by scripts/firmware-images.mjs), so deploying needs no PlatformIO or Python.
// From a checkout without that folder, the same files are fetched from the published package on jsDelivr.
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export interface FirmwareManifest {
  version: string;
  flashMode: string;
  flashFreq: string;
  boards: Record<string, { name: string; flashSize: string; parts: { file: string; offset: number; sha256: string }[] }>;
}

/** cli/firmware, both from src/ (a checkout) and from dist/ (the npm package). */
export const bundledDir = () => join(dirname(fileURLToPath(import.meta.url)), "..", "firmware");

export function isManifest(x: unknown): x is FirmwareManifest {
  const m = x as FirmwareManifest;
  return !!m && typeof m.version === "string" && !!m.boards && Object.values(m.boards).every((b) => Array.isArray(b.parts) && b.parts.every((p) => typeof p.file === "string" && typeof p.offset === "number" && /^[0-9a-f]{64}$/.test(p.sha256)));
}

const sha256 = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");

/** Copies (or downloads) the firmware into `<dest>` (the website's build output, served at /firmware/). */
export async function stageFirmware(
  dest: string,
  cliVersion: string,
  { fetchFn = fetch, local = bundledDir() }: { fetchFn?: typeof fetch; local?: string } = {},
): Promise<{ version: string; from: string }> {
  rmSync(dest, { recursive: true, force: true });
  if (existsSync(join(local, "manifest.json"))) {
    const m: unknown = JSON.parse(readFileSync(join(local, "manifest.json"), "utf8"));
    if (!isManifest(m)) throw new Error("cli/firmware/manifest.json isn't a firmware manifest");
    cpSync(local, dest, { recursive: true });
    return { version: m.version, from: "this package" };
  }
  const base = `https://cdn.jsdelivr.net/npm/phonepilot@${cliVersion === "dev" ? "latest" : cliVersion}/firmware/`;
  const res = await fetchFn(base + "manifest.json");
  const m: unknown = res.ok ? await res.json().catch(() => null) : null;
  if (!isManifest(m)) throw new Error(`no firmware at ${base} (HTTP ${res.status})`);
  for (const board of Object.values(m.boards)) {
    for (const part of board.parts) {
      const r = await fetchFn(base + part.file);
      const bytes = new Uint8Array(await r.arrayBuffer());
      if (!r.ok || sha256(bytes) !== part.sha256) throw new Error(`${part.file} didn't match its checksum`);
      mkdirSync(dirname(join(dest, part.file)), { recursive: true });
      writeFileSync(join(dest, part.file), bytes);
    }
  }
  writeFileSync(join(dest, "manifest.json"), JSON.stringify(m, null, 2));
  return { version: m.version, from: "the published npm package" };
}
