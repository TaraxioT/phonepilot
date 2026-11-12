import { z } from "zod";
import { Action } from "./action.js";
import { Platform } from "./phone.js";

export const Recipe = z.object({ id: z.string(), name: z.string().min(1).max(80), platform: Platform, version: z.number().int().min(1),
  params: z.record(z.string().regex(/^[a-z][a-z0-9_]*$/), z.object({ description: z.string().optional(), secret: z.boolean().default(false) })).default({}),
  steps: z.array(Action).min(1).max(200) });
export const RecipeDraft = Recipe.omit({ id: true, version: true });

export type Recipe = z.infer<typeof Recipe>;
export type RecipeDraft = z.infer<typeof RecipeDraft>;
