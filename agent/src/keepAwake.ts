// While a run is active on macOS, `caffeinate -i -w <pid>` keeps the Mac from idle-sleeping (and exits with us).
// Elsewhere, or when caffeinate is missing, this does nothing.
import { type ChildProcess, spawn } from "node:child_process";

export type SpawnFn = (cmd: string, args: string[]) => Pick<ChildProcess, "kill" | "on">;

export class KeepAwake {
  private child: Pick<ChildProcess, "kill" | "on"> | null = null;
  private unavailable: boolean;

  constructor(
    private readonly opts: { platform?: NodeJS.Platform; pid?: number; spawn?: SpawnFn; log?: (m: string) => void } = {},
  ) {
    this.unavailable = (opts.platform ?? process.platform) !== "darwin";
  }

  get active(): boolean {
    return this.child !== null;
  }

  /** Call with the number of active runs. */
  update(activeRuns: number): void {
    if (activeRuns > 0) this.hold();
    else this.release();
  }

  private hold(): void {
    if (this.child || this.unavailable) return;
    const spawnFn: SpawnFn = this.opts.spawn ?? ((cmd, args) => spawn(cmd, args, { stdio: "ignore" }));
    let child: Pick<ChildProcess, "kill" | "on">;
    try {
      child = spawnFn("caffeinate", ["-i", "-w", String(this.opts.pid ?? process.pid)]);
    } catch {
      this.unavailable = true;
      return;
    }
    this.child = child;
    child.on("error", () => {
      // ENOENT: no caffeinate on this machine; stay quiet and stop trying.
      this.unavailable = true;
      if (this.child === child) this.child = null;
    });
    child.on("exit", () => {
      if (this.child === child) this.child = null;
    });
    this.opts.log?.("keeping the Mac awake while runs are active (caffeinate)");
  }

  release(): void {
    const child = this.child;
    if (!child) return;
    this.child = null;
    try {
      child.kill();
    } catch {
      // already gone
    }
    this.opts.log?.("no active runs; the Mac may sleep again");
  }
}
