// Lane R. Cron trigger (every minute): start due scheduled recipe runs.
import type { Env } from "../env.js";

export async function handleScheduled(_controller: ScheduledController, _env: Env, _ctx: ExecutionContext): Promise<void> {
  // not_implemented: no-op until lane R implements schedules.
}
