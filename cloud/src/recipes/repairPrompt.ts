// Lane R. Prompt for the repair agent run started when a recipe checkpoint fails.
import type { ActionError, Recipe } from "@phonepilot/contracts";

/** Param name parts that mark a value as secret (names are snake_case, /^[a-z][a-z0-9_]*$/). */
const SECRET_PARTS = new Set(["secret", "password", "passwd", "pass", "passcode", "pin", "otp", "token", "apikey", "cvv", "cvc", "iban", "ssn"]);
const SECRET_DESCRIPTION = /\b(secret|password|passcode|pin|otp|token|api key|cvv|cvc)\b/i;

/**
 * A param is secret when the recipe marks it `secret: true`. As a fallback for recipes saved without the flag, it is
 * also secret when any part of its name, or its description, says so.
 */
export function isSecretParam(name: string, spec: { description?: string | undefined; secret?: boolean | undefined }): boolean {
  return spec.secret === true || name.split("_").some((p) => SECRET_PARTS.has(p)) || SECRET_DESCRIPTION.test(spec.description ?? "");
}

/** Param values for the prompt: secret ones as ***, and secret values masked wherever they appear in the others. */
export function maskedParams(recipe: Recipe, params: Record<string, string>): Record<string, string> {
  const secret = (n: string) => isSecretParam(n, recipe.params[n] ?? {});
  const secretValues = Object.entries(params).filter(([n, v]) => secret(n) && v.length > 0).map(([, v]) => v)
    .sort((a, b) => b.length - a.length);
  const out: Record<string, string> = {};
  for (const [n, v] of Object.entries(params)) {
    out[n] = secret(n) ? "***" : secretValues.reduce((acc, s) => acc.split(s).join("***"), v);
  }
  return out;
}

export function buildRepairPrompt(recipe: Recipe, failedIndex: number, error: ActionError, params: Record<string, string>): string {
  const failed = recipe.steps[failedIndex];
  const shown = maskedParams(recipe, params);
  const paramLines = Object.entries(shown).map(([n, v]) => (v === "***" ? `- ${n} = ***` : `- ${n} = ${JSON.stringify(v)}`));
  return [
    `You are repairing the saved recipe "${recipe.name}" (id ${recipe.id}, version ${recipe.version}, ${recipe.platform}).`,
    `Replay failed at step index ${failedIndex} (step ${failedIndex + 1} of ${recipe.steps.length}) with ${error}.`,
    `Failed step: ${JSON.stringify(failed)}`,
    `Steps before index ${failedIndex} ran successfully; the phone shows whatever came after them.`,
    "",
    "Param values for this run (secret values are shown as *** and must not be guessed or typed from memory):",
    ...(paramLines.length ? paramLines : ["- (none)"]),
    "",
    "Recipe JSON:",
    JSON.stringify(recipe, null, 2),
    "",
    "Look at the screen first. Then finish the original goal from the current screen, then call save_recipe with a corrected full recipe.",
    "The corrected recipe keeps the same name, platform and params, uses {{param}} placeholders instead of literal param values,",
    "prefers tap_text and expect checkpoints over raw coordinates, and keeps approve:true on steps that send, pay, delete or post.",
    "It is saved as a draft for the user to review; it does not replace the active version.",
    "If a secret value is needed and is not on screen, stop and finish failed instead of guessing it.",
  ].join("\n");
}
