// PlatformIO for the Keyboard firmware. The ESP32 platform needs PlatformIO running on Python 3.10–3.14, and a
// PlatformIO on a newer Python (e.g. Homebrew's, on 3.15) fails with "Python version must be …". So every candidate is
// checked by its own interpreter, and Phonepilot can set up its own copy in ~/.phonepilot/platformio when none fits.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { run, which } from "./exec.ts";

export const SUPPORTED_PYTHON = { min: [3, 10], max: [3, 14] } as const;
export const managedDir = () => join(homedir(), ".phonepilot", "platformio");

export interface Pio {
  path: string;
  python: string | null;
  /** PlatformIO Core's own version, e.g. "6.2.0" (null when it wouldn't start). */
  version: string | null;
  ok: boolean;
  /** Why it can't build the firmware, in a few words; absent when ok. */
  why?: string;
}

/** The PlatformIO Core the firmware's pinned ESP32 platform (firmware/platformio.ini) was built and tested with. */
export const PIO_VERSION = "6.2.0";

/** The pinned ESP32 platform wants Core >= 6.2.0 and compares semver-style, so a suffixed build such as
 *  "6.2.0.post1" counts as older and is refused ("not compatible with PlatformIO Core v6.2.0-post.1"). */
export function pioVersionOk(v: string | null): boolean {
  const m = v ? /^(\d+)\.(\d+)\.(\d+)$/.exec(v) : null;
  if (!m) return false;
  const [a, b, c] = m.slice(1).map(Number) as [number, number, number];
  return a > 6 || (a === 6 && (b > 2 || (b === 2 && c >= 0)));
}

export function pythonSupported(version: string | null): boolean {
  if (!version) return false;
  const [maj, min] = version.split(".").map(Number) as [number, number];
  const lo = SUPPORTED_PYTHON.min;
  const hi = SUPPORTED_PYTHON.max;
  return (maj > lo[0] || (maj === lo[0] && min >= lo[1])) && (maj < hi[0] || (maj === hi[0] && min <= hi[1]));
}

/** Every PlatformIO on this machine, best first: Phonepilot's own, PlatformIO's installer, other venvs, then PATH. */
export function pioCandidates(): string[] {
  const home = homedir();
  const out = [process.env.PHONEPILOT_PIO, join(managedDir(), "bin", "pio"), join(home, ".platformio", "penv", "bin", "pio")];
  const share = join(home, ".local", "share");
  try {
    for (const d of readdirSync(share)) if (/pio|platformio/i.test(d)) out.push(join(share, d, "bin", "pio"));
  } catch {
    // no ~/.local/share
  }
  out.push(which("pio") ?? undefined, which("platformio") ?? undefined);
  return [...new Set(out.filter((p): p is string => !!p && existsSync(p)))];
}

/** The Python a pio script runs on: the venv's own python next to it, else its shebang. A long path gets a `/bin/sh`
 *  trampoline instead of a plain shebang (pip and uv write `'''exec' '/path/python' "$0" "$@"`), handled too. */
export function interpretersOf(pio: string, script: string): string[] {
  const out: string[] = [];
  for (const name of ["python", "python3"]) {
    const sibling = join(dirname(pio), name);
    if (existsSync(sibling)) out.push(sibling);
  }
  const shebang = /^#!\s*(\S+)(?:\s+(\S+))?/.exec(script.split("\n")[0] ?? "")?.slice(1).filter(Boolean).pop();
  if (shebang && !/\/(ba|z|da)?sh$/.test(shebang)) out.push(shebang);
  const trampoline = /exec'\s+(?:'([^']+)'|"([^"]+)")/.exec(script);
  if (trampoline) out.push((trampoline[1] ?? trampoline[2])!);
  return [...new Set(out)];
}

async function pythonOf(pio: string): Promise<string | null> {
  let script = "";
  try {
    script = readFileSync(pio, "utf8").slice(0, 600);
  } catch {
    // unreadable: only the sibling check applies
  }
  for (const interpreter of interpretersOf(pio, script)) {
    const r = await run(interpreter, ["-c", "import sys; print('%d.%d' % sys.version_info[:2])"]);
    if (r.code === 0 && /^\d+\.\d+$/.test(r.stdout.trim())) return r.stdout.trim();
  }
  return null;
}

async function versionOf(pio: string): Promise<string | null> {
  const r = await run(pio, ["--version"]);
  return r.code === 0 ? (/version\s+(\S+)/.exec(r.stdout)?.[1] ?? null) : null;
}

export async function findPio(): Promise<{ best: Pio | null; all: Pio[] }> {
  const all: Pio[] = [];
  for (const path of pioCandidates()) {
    const python = await pythonOf(path);
    const version = await versionOf(path);
    const why = !pythonSupported(python) ? `Python ${python ?? "?"}, needs 3.10–3.14` : !pioVersionOk(version) ? `version ${version ?? "?"}, needs ${PIO_VERSION}` : undefined;
    all.push({ path, python, version, ok: !why, why });
  }
  return { best: all.find((p) => p.ok) ?? null, all };
}

/** How Phonepilot can make its own PlatformIO: with uv (fetches a Python if needed), or a local Python 3.10–3.14. */
export function installPlan(): { label: string; steps: [string, string[]][] } | null {
  const dir = managedDir();
  const py = join(dir, "bin", "python");
  const uv = which("uv");
  if (uv) {
    return {
      label: `uv venv --python 3.13 ${dir} && uv pip install platformio==${PIO_VERSION}`,
      steps: [[uv, ["venv", "--python", "3.13", "--allow-existing", dir]], [uv, ["pip", "install", "--python", py, `platformio==${PIO_VERSION}`]]],
    };
  }
  for (const v of ["3.14", "3.13", "3.12", "3.11", "3.10"]) {
    const local = which(`python${v}`);
    if (local) {
      return {
        label: `python${v} -m venv ${dir} && pip install platformio==${PIO_VERSION}`,
        steps: [[local, ["-m", "venv", dir]], [join(dir, "bin", "pip"), ["install", `platformio==${PIO_VERSION}`]]],
      };
    }
  }
  return null;
}
