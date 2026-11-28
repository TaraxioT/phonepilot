// Terminal look: the wordmark, colours, and small layout helpers on top of @clack/prompts.
import * as p from "@clack/prompts";
import pc from "picocolors";

export { p, pc };

const truecolor = (): boolean => {
  if (!process.stdout.isTTY || process.env.NO_COLOR) return false;
  const ct = process.env.COLORTERM ?? "";
  return ct.includes("truecolor") || ct.includes("24bit") || process.env.TERM_PROGRAM === "iTerm.app" || process.env.TERM_PROGRAM === "WezTerm" || process.env.TERM_PROGRAM === "ghostty";
};

/** Linear blend between two RGB colours, applied per column. */
function gradient(line: string, from: [number, number, number], to: [number, number, number]): string {
  if (!truecolor()) return pc.cyan(line);
  const chars = [...line];
  const n = Math.max(chars.length - 1, 1);
  return chars
    .map((ch, i) => {
      if (ch === " ") return ch;
      const t = i / n;
      const [r, g, b] = from.map((c, k) => Math.round(c + (to[k]! - c) * t)) as [number, number, number];
      return `\x1b[38;2;${r};${g};${b}m${ch}`;
    })
    .join("") + "\x1b[0m";
}

const WORDMARK = [
  "█▀█ █ █ █▀█ █▄ █ █▀▀ █▀█ █ █   █▀█ ▀█▀",
  "█▀▀ █▀█ █▄█ █ ▀█ ██▄ █▀▀ █ █▄▄ █▄█  █ ",
];

export function banner(version: string): void {
  const from: [number, number, number] = [94, 234, 212];
  const to: [number, number, number] = [167, 139, 250];
  console.log();
  for (const line of WORDMARK) console.log("  " + gradient(line, from, to));
  console.log();
  console.log(`  ${pc.bold("Leave your phones at home. Use them from anywhere.")} ${pc.dim(version === "dev" ? "(from source)" : `v${version}`)}`);
  console.log();
}

/** A section header between steps: "── 2/5  The hub on Cloudflare ─────". */
export function step(index: number, total: number, title: string): void {
  const width = Math.min(process.stdout.columns ?? 80, 80);
  const head = ` ${pc.dim(`${index}/${total}`)}  ${pc.bold(title)} `;
  const visible = ` ${index}/${total}  ${title} `.length;
  console.log();
  console.log(pc.dim("──") + head + pc.dim("─".repeat(Math.max(width - visible - 2, 4))));
}

export const ok = (s: string) => `${pc.green("✔")} ${s}`;
export const bad = (s: string) => `${pc.red("✖")} ${s}`;
export const warn = (s: string) => `${pc.yellow("▲")} ${s}`;
export const dot = (s: string) => `${pc.dim("·")} ${s}`;
export const link = (url: string) => pc.underline(pc.cyan(url));
export const code = (s: string) => pc.cyan(s);

/** Ends the program when the person pressed Ctrl-C / Esc on a prompt. */
export function guard<T>(value: T): Exclude<T, symbol> {
  if (p.isCancel(value)) {
    p.cancel("Stopped. Run it again any time; finished steps are remembered.");
    process.exit(130);
  }
  return value as Exclude<T, symbol>;
}

/** A problem the person can fix: shown as a sentence and a hint, never a stack trace. */
export class UserError extends Error {
  readonly hint?: string;
  constructor(message: string, hint?: string) {
    super(message);
    this.hint = hint;
  }
}
