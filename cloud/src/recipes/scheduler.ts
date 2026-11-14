// Lane R. Cron trigger (every minute): start due scheduled recipe runs.
import type { Env } from "../env.js";
import { nextCronTime } from "./cron.js";
import { startRecipeRun } from "./runs.js";
import { claimScheduleSlot, dueSchedules } from "./store.js";

/**
 * Starts each due schedule once and moves next_run_at to the next slot after `now` (missed slots collapse into one run).
 * The slot is claimed with a compare-and-set before starting, so overlapping cron invocations can't double-start.
 * A run that can't start (Clicker busy, recipe has no active version, the phone has no Clicker serving it) skips that
 * slot. Schedules whose phone is gone (NULL or deleted) are paused and never due (store.dueSchedules).
 */
export async function runDueSchedules(env: Env, now: number): Promise<void> {
  for (const s of await dueSchedules(env.DB, now)) {
    let next: number;
    try {
      next = nextCronTime(s.cron, now);
    } catch (e) {
      console.error(`schedule ${s.recipeId}: ${e instanceof Error ? e.message : String(e)}`);
      continue;
    }
    if (!(await claimScheduleSlot(env.DB, s.recipeId, s.nextRunAt, next))) continue;
    try {
      await startRecipeRun(env, { phoneId: s.phoneId, recipeId: s.recipeId, params: s.params, trigger: "schedule" });
    } catch (e) {
      console.warn(`schedule ${s.recipeId} skipped: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
}

export async function handleScheduled(controller: ScheduledController, env: Env, _ctx: ExecutionContext): Promise<void> {
  await runDueSchedules(env, controller.scheduledTime);
}
