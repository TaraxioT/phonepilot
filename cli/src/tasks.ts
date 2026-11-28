// Spinners and live logs for long steps.
import type { RunResult } from "./exec.ts";
import { p, UserError } from "./ui.ts";

/** Runs `fn` under a spinner; the spinner ends with `done` (or the returned string) or the error. */
export async function spin<T>(message: string, fn: () => Promise<T>, done?: string | ((v: T) => string)): Promise<T> {
  const s = p.spinner();
  s.start(message);
  try {
    const v = await fn();
    s.stop(typeof done === "function" ? done(v) : (done ?? message));
    return v;
  } catch (e) {
    s.error(e instanceof Error ? e.message : String(e));
    throw e;
  }
}

/** A command whose output scrolls in a small window while it runs, collapses on success, stays visible on failure. */
export async function streamed(title: string, fn: (onLine: (l: string) => void) => Promise<RunResult>, done?: string): Promise<RunResult> {
  const log = p.taskLog({ title, limit: 8, retainLog: false });
  const r = await fn((l) => log.message(l.length > 160 ? l.slice(0, 157) + "…" : l));
  if (r.code === 0) log.success(done ?? title);
  else {
    // The log above already shows the output; the error only names the step.
    log.error(`${title}: failed`, { showLog: true });
    throw new UserError(`${title} failed (its output is above).`);
  }
  return r;
}

export function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}
