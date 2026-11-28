// Running other programs: captured, streamed line by line, or handed the terminal (for browser logins).
import { spawn } from "node:child_process";
import { accessSync, constants } from "node:fs";
import { delimiter, join } from "node:path";

export interface RunOptions {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  /** Written to the program's stdin, then closed. */
  input?: string;
  /** Called for every output line (stdout and stderr), e.g. to feed a task log. */
  onLine?: (line: string) => void;
  /** Hand the terminal to the program (interactive logins). Nothing is captured. */
  inherit?: boolean;
}

export interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
}

export function run(cmd: string, args: string[], opts: RunOptions = {}): Promise<RunResult> {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, {
      cwd: opts.cwd,
      env: { ...process.env, ...opts.env },
      stdio: opts.inherit ? "inherit" : ["pipe", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    if (!opts.inherit) {
      const lines = (chunk: string) => {
        if (!opts.onLine) return;
        for (const l of chunk.split(/\r?\n|\r/)) if (l.trim()) opts.onLine(stripAnsi(l));
      };
      child.stdout!.setEncoding("utf8").on("data", (d: string) => { stdout += d; lines(d); });
      child.stderr!.setEncoding("utf8").on("data", (d: string) => { stderr += d; lines(d); });
      if (opts.input !== undefined) child.stdin!.end(opts.input);
      else child.stdin!.end();
    }
    child.on("error", (e) => resolve({ code: 127, stdout, stderr: stderr + String(e.message) }));
    child.on("close", (code) => resolve({ code: code ?? 1, stdout, stderr }));
  });
}

export function stripAnsi(s: string): string {
  // eslint-disable-next-line no-control-regex
  return s.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, "");
}

/** Absolute path of an executable on PATH, or null. */
export function which(cmd: string): string | null {
  for (const dir of (process.env.PATH ?? "").split(delimiter)) {
    if (!dir) continue;
    const full = join(dir, cmd);
    try {
      accessSync(full, constants.X_OK);
      return full;
    } catch {
      // keep looking
    }
  }
  return null;
}

/** The last meaningful lines of a failed command, for an error message. */
export function tail(r: RunResult, lines = 12): string {
  return stripAnsi(`${r.stdout}\n${r.stderr}`)
    .split("\n")
    .map((l) => l.replace(/^[│┌└]\s?/, "").trimEnd())
    .filter((l) => l.trim())
    .slice(-lines)
    .join("\n");
}
