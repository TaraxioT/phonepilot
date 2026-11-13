// One run as it happens: the stored events from GET /api/runs/:id merged with what the rig socket pushes.
import type { StoredRunEvent } from "@esp-auto/contracts";
import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useMemo } from "react";
import { keys, useRecipes, useRun } from "./api";
import { mergeRunEvents } from "./timeline";
import { useRigSocket, useRigSocketEffects } from "./ws";

export function useLiveRun(runId: string) {
  const detail = useRun(runId);
  const rigId = detail.data?.run.rigId ?? null;
  const live = useRigSocket(rigId);
  const qc = useQueryClient();

  // A status change or the terminal event means the run row changed too (status, summary, endedAt): refetch it.
  const onEvent = useCallback((e: StoredRunEvent) => {
    if (e.runId !== runId) return;
    if (e.event.type === "done" || e.event.type === "status") {
      void qc.invalidateQueries({ queryKey: keys.run(runId) });
      void qc.invalidateQueries({ queryKey: ["runs"] });
    }
  }, [qc, runId]);
  useRigSocketEffects(rigId, { event: onEvent });

  const events = useMemo(
    () => mergeRunEvents(detail.data?.events ?? [], live.events.filter((e) => e.runId === runId)),
    [detail.data, live.events, runId],
  );
  return { detail, events, live };
}

/** "What Android version am I on?" for an agent run; the routine's name for a routine run. */
export function useRunTitle() {
  const recipes = useRecipes();
  return useCallback((run: { id: string; prompt: string | null; recipeId: string | null; recipeVersion: number | null }) => {
    if (run.prompt) return run.prompt;
    if (run.recipeId) {
      const name = recipes.data?.recipes.find((r) => r.id === run.recipeId)?.name ?? run.recipeId;
      return `${name}${run.recipeVersion ? ` v${run.recipeVersion}` : ""}`;
    }
    return run.id;
  }, [recipes.data]);
}

export const ACTIVE_STATUSES = new Set(["queued", "running", "waiting_approval"]);
