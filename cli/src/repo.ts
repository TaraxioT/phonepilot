// Finding (or fetching) the Phonepilot source checkout every other step works in.
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { run, which } from "./exec.ts";

export const REPO_URL = process.env.PHONEPILOT_REPO ?? "https://github.com/0xgeorgemathew/phonepilot.git";

export function isCheckout(dir: string): boolean {
  return existsSync(join(dir, "pnpm-workspace.yaml")) && existsSync(join(dir, "cloud", "wrangler.jsonc")) && existsSync(join(dir, "agent", "package.json"));
}

/** Walks up from `from` to the checkout root, or null. */
export function findCheckout(from = process.cwd()): string | null {
  let dir = resolve(from);
  for (;;) {
    if (isCheckout(dir)) return dir;
    const up = dirname(dir);
    if (up === dir) return null;
    dir = up;
  }
}

/** The pnpm the checkout pins (package.json packageManager), run through npx when pnpm isn't installed. */
export function pnpmCommand(root: string): { cmd: string; pre: string[] } {
  if (which("pnpm")) return { cmd: "pnpm", pre: [] };
  let version = "latest";
  try {
    const pm = (JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { packageManager?: string }).packageManager;
    if (pm?.startsWith("pnpm@")) version = pm.slice(5).split("+")[0]!;
  } catch {
    // default
  }
  return { cmd: "npx", pre: ["-y", `pnpm@${version}`] };
}

export function pnpm(root: string, args: string[], opts: Parameters<typeof run>[2] = {}) {
  const { cmd, pre } = pnpmCommand(root);
  return run(cmd, [...pre, ...args], { cwd: root, ...opts });
}

export async function clone(target: string, onLine?: (l: string) => void) {
  return run("git", ["clone", "--depth", "1", REPO_URL, target], { onLine });
}
