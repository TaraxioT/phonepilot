// Lane A. Runs the Agent SDK server image (agent/Dockerfile), one per rig (DO name = rigId).
import { Container, type StopParams } from "@cloudflare/containers";
import { getRun, isTerminal } from "../db.js";
import type { Env } from "../env.js";
import { failAgentRun, lastEventAt, runVerdict, type TrackedRun, WATCHDOG_EVERY_S } from "./watchdog.js";

/** Optional: AGENT_MODEL overrides the agent's default model (Sonnet 5.5); REQUIRE_APPROVALS=1 turns approvals back on. */
type AgentEnv = Env & { AGENT_MODEL?: string; REQUIRE_APPROVALS?: string };

/** The only Worker values the container sees. */
export function agentEnvVars(env: AgentEnv): Record<string, string> {
  const vars: Record<string, string> = { ANTHROPIC_API_KEY: env.ANTHROPIC_API_KEY, INTERNAL_TOKEN: env.INTERNAL_TOKEN, HUB_BASE_URL: env.HUB_BASE_URL };
  if (env.ANTHROPIC_WORKSPACE_ID) vars.ANTHROPIC_WORKSPACE_ID = env.ANTHROPIC_WORKSPACE_ID;
  if (env.AGENT_MODEL) vars.AGENT_MODEL = env.AGENT_MODEL;
  if (env.REQUIRE_APPROVALS) vars.REQUIRE_APPROVALS = env.REQUIRE_APPROVALS;
  return vars;
}

export class AgentContainer extends Container<Env> {
  override defaultPort = 8080;
  override sleepAfter = "15m";

  constructor(ctx: DurableObjectState<Env>, env: Env) {
    super(ctx, env);
    this.envVars = agentEnvVars(env);
  }

  /**
   * sleepAfter counts inbound requests only, and a run talks to the Worker outbound. Keep the container up while
   * it reports an active run (a run waiting 10 minutes on an approval must not be killed).
   */
  override async onActivityExpired(): Promise<void> {
    try {
      const res = await this.containerFetch("http://agent/healthz");
      const { activeRuns } = (await res.json()) as { activeRuns?: number };
      if ((activeRuns ?? 0) > 0) {
        this.renewActivityTimeout();
        return;
      }
    } catch (e) {
      console.warn("AgentContainer healthz before sleep failed", e instanceof Error ? e.message : e);
    }
    await super.onActivityExpired();
  }
  /** Called by startAgentRun once the container accepted a run: remember it and start the watchdog. */
  async trackRun(run: { runId: string; rigId: string }): Promise<void> {
    await this.ctx.storage.put<TrackedRun>("run", { ...run, startedAt: Date.now() });
    await this.schedule(WATCHDOG_EVERY_S, "checkRun");
  }

  /** Cancels `runId` if the container is running it; a stopped container is not started for this. Stops watching it. */
  async cancelRun(runId: string): Promise<void> {
    if (this.ctx.container?.running) {
      const res = await this.containerFetch(`http://agent/runs/${encodeURIComponent(runId)}/cancel`, { method: "POST" });
      await res.body?.cancel();
    }
    const tracked = await this.ctx.storage.get<TrackedRun>("run");
    if (tracked?.runId === runId) await this.ctx.storage.delete("run");
  }

  /** Watchdog: fails the tracked run if the container died, lost it, or it stopped making progress. */
  async checkRun(): Promise<void> {
    const tracked = await this.ctx.storage.get<TrackedRun>("run");
    if (!tracked) return;
    const running = this.ctx.container?.running ?? false;
    let runIds: string[] | null = null;
    if (running) {
      try {
        // Only when running: containerFetch would start a stopped container.
        const res = await this.containerFetch("http://agent/healthz");
        runIds = ((await res.json()) as { runIds?: string[] }).runIds ?? null;
      } catch (e) {
        console.warn("watchdog: healthz failed", e instanceof Error ? e.message : e);
      }
    }
    const verdict = runVerdict(await getRun(this.env.DB, tracked.runId), { running, runIds },
      await lastEventAt(this.env.DB, tracked.runId), Date.now());
    if (verdict.kind === "ok") {
      await this.schedule(WATCHDOG_EVERY_S, "checkRun");
      return;
    }
    if (verdict.kind === "fail") {
      console.error("watchdog: failing run", tracked.runId, verdict.summary);
      if (running) await this.containerFetch(`http://agent/runs/${encodeURIComponent(tracked.runId)}/cancel`, { method: "POST" }).catch(() => undefined);
      await failAgentRun(this.env, tracked.rigId, tracked.runId, verdict.summary);
    }
    await this.ctx.storage.delete("run");
  }

  /** The container stopped: if its run had not ended, fail it now instead of waiting for the watchdog. */
  override async onStop(params: StopParams): Promise<void> {
    const tracked = await this.ctx.storage.get<TrackedRun>("run");
    if (!tracked) return;
    const run = await getRun(this.env.DB, tracked.runId);
    if (run && !isTerminal(run.status)) {
      await failAgentRun(this.env, tracked.rigId, tracked.runId,
        `The agent container stopped (exit code ${params.exitCode}, ${params.reason}) while the run was going, so the run did not finish.`);
    }
    await this.ctx.storage.delete("run");
  }
}
