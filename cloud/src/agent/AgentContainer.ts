// Lane A. Runs the Agent SDK server image (agent/Dockerfile), one per rig (DO name = rigId).
import { Container } from "@cloudflare/containers";
import type { Env } from "../env.js";

/** Optional: AGENT_MODEL overrides the agent's default model (Sonnet 5.5). */
type AgentEnv = Env & { AGENT_MODEL?: string };

/** The only Worker values the container sees. */
export function agentEnvVars(env: AgentEnv): Record<string, string> {
  const vars: Record<string, string> = { ANTHROPIC_API_KEY: env.ANTHROPIC_API_KEY, INTERNAL_TOKEN: env.INTERNAL_TOKEN, HUB_BASE_URL: env.HUB_BASE_URL };
  if (env.ANTHROPIC_WORKSPACE_ID) vars.ANTHROPIC_WORKSPACE_ID = env.ANTHROPIC_WORKSPACE_ID;
  if (env.AGENT_MODEL) vars.AGENT_MODEL = env.AGENT_MODEL;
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
}
