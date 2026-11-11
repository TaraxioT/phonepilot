// Lane R. Replays a recipe without LLM calls; starts a repair run when a checkpoint fails.
import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";
import type { Env } from "../env.js";

export interface RecipeRunParams {
  runId: string;
  rigId: string;
  recipeId: string;
  version: number;
  params: Record<string, string>;
}

export class RecipeRunWorkflow extends WorkflowEntrypoint<Env, RecipeRunParams> {
  async run(_event: WorkflowEvent<RecipeRunParams>, _step: WorkflowStep): Promise<void> {
    throw new Error("not_implemented");
  }
}
