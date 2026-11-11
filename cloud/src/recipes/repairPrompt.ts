// Lane R. Prompt for the repair agent run started when a recipe checkpoint fails. Task R3 completes this.
import type { ActionError, Recipe } from "@esp-auto/contracts";

export function buildRepairPrompt(recipe: Recipe, failedIndex: number, error: ActionError, params: Record<string, string>): string {
  return [
    `Recipe "${recipe.name}" (id ${recipe.id}, version ${recipe.version}) failed at step index ${failedIndex} with ${error}.`,
    `Recipe JSON: ${JSON.stringify(recipe)}`,
    `Failed step: ${JSON.stringify(recipe.steps[failedIndex])}`,
    `Params: ${JSON.stringify(params)}`,
    "Finish the original goal from the current screen, then call save_recipe with a corrected full recipe.",
  ].join("\n");
}
