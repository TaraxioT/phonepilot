// Lane R. Replays a recipe without LLM calls; starts a repair run when a checkpoint fails.
import {
  type ActionError, APPROVAL_TTL_MS, type ApprovalState, type Frame, type FrameMeta, type HubClient, type PointerMode, type Recipe,
  type RigStatus, type RunEvent, type RunStatus, hubErrorCode,
} from "@esp-auto/contracts";
import { performAction } from "@esp-auto/core";
import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep, type WorkflowStepConfig } from "cloudflare:workers";
import type { Env } from "../env.js";
import { workflowDeps } from "./runs.js";

export interface RecipeRunParams {
  runId: string;
  /** The Clicker hub the run holds (resolved from the phone when the run started). */
  rigId: string;
  /** The phone the routine runs on, and its name then (absent on runs started before phones-first). */
  phoneId?: string;
  phoneName?: string;
  recipeId: string;
  version: number;
  params: Record<string, string>;
}

export interface RepairRequest {
  recipe: Recipe;
  failedIndex: number;
  error: ActionError;
  detail: string;
  params: Record<string, string>;
}

/** Everything the replay needs from the outside world; the Workflow wires the real ones (runs.ts), tests pass fakes. */
export interface RecipeRunDeps {
  hub: HubClient;
  /**
   * When false (the default, REQUIRE_APPROVALS unset), steps marked `approve: true` run without asking; the flag stays
   * in the recipe so approvals can be turned back on.
   */
  requireApprovals: boolean;
  status(): Promise<RigStatus>;
  emit(ev: RunEvent): Promise<void>;
  loadRecipe(recipeId: string, version: number): Promise<Recipe>;
  setRunStatus(status: RunStatus, summary?: string): Promise<void>;
  createApproval(summary: string, frameKey: string | null): Promise<string>;
  /** Long-polls up to waitMs; returns the current state. */
  waitApproval(approvalId: string, waitMs: number): Promise<ApprovalState>;
  /** Frees the rig if this run still holds it (DeviceHub.releaseRun). */
  releaseRun(): Promise<void>;
  /** Starts the repair agent run; returns its runId, or null when the rig is busy. Throws when the agent could not start. */
  startRepair(req: RepairRequest): Promise<string | null>;
  sleep(ms: number): Promise<void>;
}

/** The part of WorkflowStep the replay uses. */
export interface StepLike {
  do<T>(name: string, config: WorkflowStepConfig, fn: () => Promise<T>): Promise<T>;
}

export interface RecipeRunResult {
  outcome: "succeeded" | "failed";
  summary: string;
  repairRunId?: string;
}

const NO_RETRY: WorkflowStepConfig = { retries: { limit: 0, delay: 0 } };
export const APPROVAL_POLL_MS = 25_000;
/** Polls cover the approval TTL plus slack; an approval still pending after that is treated as denied. */
const MAX_APPROVAL_POLLS = Math.ceil(APPROVAL_TTL_MS / APPROVAL_POLL_MS) + 2;
/** Checkpoint failures a repair agent can fix. Offline, paused, denied and unsupported failures are not repaired. */
const REPAIRABLE: ActionError[] = ["text_not_found", "expect_timeout"];

const defaultPointerMode = (r: Recipe): PointerMode => (r.platform === "ios" ? "abs_mouse" : "touch");
const meta = (f: Frame): FrameMeta => {
  const { jpeg: _jpeg, ...rest } = f;
  return rest;
};
/** performAction only reads w/h of lastFrame; step results can't carry the JPEG. */
const asFrame = (m: FrameMeta): Frame => ({ ...m, jpeg: new Uint8Array() });
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

const FAILURE_TEXT: Record<string, string> = {
  text_not_found: "The AI couldn't find the text on the screen.",
  expect_timeout: "The screen never showed what the routine expected.",
  phone_offline: "The phone isn't connected. Open PhoneBridge on it.",
  bridge_offline: "The Clicker is offline. Check that it is plugged in and on Wi-Fi.",
  paused: "The AI was stopped on this phone.",
  approval_denied: "You declined this step.",
  approval_required: "This step needs your approval.",
};

function failureText(error: string, detail: string): string {
  return FAILURE_TEXT[error] ?? (detail || "Something went wrong.");
}

/** Why a repair run did not start, for the recipe run summary. */
function repairStartProblem(e: unknown): string {
  if (hubErrorCode(e) === "runner_offline") return "The AI isn't running on your computer. Start the AI on your Mac, then try again.";
  return errText(e).slice(0, 200);
}

/**
 * Terminal bookkeeping: D1 status first (source of truth), then the done event (best-effort, so a dead event path can't
 * wedge the run), then free the rig.
 */
async function close(deps: RecipeRunDeps, outcome: "succeeded" | "failed", summary: string): Promise<null> {
  await deps.setRunStatus(outcome, summary);
  try {
    await deps.emit({ type: "done", outcome, summary });
  } catch (e) {
    console.error("done event not delivered", e);
  }
  await deps.releaseRun();
  return null;
}

interface StepOutcome { ok: boolean; error?: ActionError; detail?: string; frame?: FrameMeta }

export async function runRecipe(p: RecipeRunParams, deps: RecipeRunDeps, step: StepLike): Promise<RecipeRunResult> {
  let recipe: Recipe | undefined;
  try {
    const start = await step.do("start", NO_RETRY, async () => {
      const r = await deps.loadRecipe(p.recipeId, p.version);
      const st = await deps.status();
      await deps.setRunStatus("running");
      await deps.emit({ type: "status", status: "running" });
      return { recipe: r, pointerMode: st.bridge.mode ?? defaultPointerMode(r) };
    });
    recipe = start.recipe;
    const rec = recipe;

    let lastFrame: FrameMeta | undefined;
    let failure: { index: number; error: ActionError; detail: string } | null = null;

    for (let i = 0; i < rec.steps.length && !failure; i++) {
      const action = rec.steps[i]!;

      if (deps.requireApprovals && action.op === "tap_text" && action.approve) {
        const { approvalId } = await step.do(`a${i}-request`, NO_RETRY, async () => {
          let frameKey: string | null = null;
          try {
            frameKey = (await deps.hub.getFrame({ ocr: true, runId: p.runId })).frameKey;
          } catch {
            // The approval can still be decided without a picture; the step itself will surface phone_offline.
          }
          const id = await deps.createApproval(`Recipe "${rec.name}" step ${i + 1}: tap "${action.text}"`, frameKey);
          await deps.setRunStatus("waiting_approval");
          await deps.emit({ type: "status", status: "waiting_approval" });
          return { approvalId: id };
        });
        let state: ApprovalState = "pending";
        for (let n = 0; state === "pending" && n < MAX_APPROVAL_POLLS; n++) {
          state = await step.do(`a${i}-wait-${n}`, NO_RETRY, () => deps.waitApproval(approvalId, APPROVAL_POLL_MS));
        }
        const approved = state === "approved";
        await step.do(`a${i}-decided`, NO_RETRY, async () => {
          if (approved) {
            await deps.setRunStatus("running");
            await deps.emit({ type: "status", status: "running" });
          } else {
            await deps.emit({ type: "recipe_step", index: i, ok: false, error: "approval_denied" });
          }
          return null;
        });
        if (!approved) {
          failure = { index: i, error: "approval_denied", detail: `approval ${state}` };
          break;
        }
      }

      const out: StepOutcome = await step.do(`s${i}`, NO_RETRY, async () => {
        const res = await performAction(action, {
          hub: deps.hub, platform: rec.platform, pointerMode: start.pointerMode, params: p.params, runId: p.runId, sleep: deps.sleep,
          ...(lastFrame ? { lastFrame: asFrame(lastFrame) } : {}),
        });
        const err = res.ok ? {} : { error: res.error, detail: res.detail };
        await deps.emit({ type: "action", action, ok: res.ok, ...err });
        await deps.emit({ type: "recipe_step", index: i, ok: res.ok, ...(res.ok ? {} : { error: res.error }) });
        return { ok: res.ok, ...err, ...(res.frame ? { frame: meta(res.frame) } : {}) };
      });
      if (out.frame) lastFrame = out.frame;
      if (!out.ok) failure = { index: i, error: out.error ?? "bridge_error", detail: out.detail ?? "" };
    }

    const outcome = failure ? "failed" : "succeeded";
    const summary = failure
      ? `Routine stopped at step ${failure.index + 1}: ${failureText(failure.error, failure.detail)}`
      : `Routine "${rec.name}" finished (${rec.steps.length} steps)`;
    await step.do("finish", NO_RETRY, () => close(deps, outcome, summary));

    if (failure && REPAIRABLE.includes(failure.error)) {
      const f = failure;
      const repair = await step.do("repair", NO_RETRY, async (): Promise<{ runId: string | null; why?: string }> => {
        try {
          return { runId: await deps.startRepair({ recipe: rec, failedIndex: f.index, error: f.error, detail: f.detail, params: p.params }) };
        } catch (e) {
          console.error("repair start failed", e);
          return { runId: null, why: repairStartProblem(e) };
        }
      });
      const repairRunId = repair?.runId ?? null;
      return repairRunId
        ? { outcome, summary: `${summary}. The AI is fixing the routine.`, repairRunId }
        : { outcome, summary: `${summary}. The AI couldn't start fixing it${repair?.why ? `: ${repair.why}` : ""}.` };
    }
    return { outcome, summary };
  } catch (e) {
    const summary = `Routine failed: ${errText(e)}`;
    await step.do("fail", NO_RETRY, () => close(deps, "failed", summary));
    return { outcome: "failed", summary };
  }
}

export class RecipeRunWorkflow extends WorkflowEntrypoint<Env, RecipeRunParams> {
  override async run(event: WorkflowEvent<RecipeRunParams>, step: WorkflowStep): Promise<RecipeRunResult> {
    const deps = workflowDeps(this.env, event.payload);
    const stepLike: StepLike = {
      // Step results here are plain JSON objects; WorkflowStep's Serializable constraint can't see that through the generic.
      do: <T>(name: string, config: WorkflowStepConfig, fn: () => Promise<T>) =>
        step.do(name, config, fn as () => Promise<never>) as Promise<T>,
    };
    return runRecipe(event.payload, deps, stepLike);
  }
}
