import type { RunDetail, StoredRunEvent } from "@esp-auto/contracts";
import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useMemo } from "react";
import { Link, useParams } from "react-router";
import { keys, useRigs, useRun } from "../api";
import { ErrorNote } from "../components/ErrorNote";
import { RigDock } from "../components/RigDock";
import { Timeline } from "../components/Timeline";
import { formatDuration, formatTime } from "../format";
import { mergeRunEvents } from "../timeline";
import { useRigSocket, useRigSocketEffects } from "../ws";

const KIND_LABEL = { agent: "Agent run", recipe: "Recipe run", repair: "Repair run" } as const;

export function Run() {
  const runId = useParams().runId!;
  const detail = useRun(runId);
  const rigId = detail.data?.run.rigId ?? null;
  const live = useRigSocket(rigId);
  const rigs = useRigs();
  const qc = useQueryClient();

  // A terminal event means the run row changed too (status, summary, endedAt): refetch it.
  const onEvent = useCallback((e: StoredRunEvent) => {
    if (e.runId !== runId) return;
    if (e.event.type === "done" || e.event.type === "status") void qc.invalidateQueries({ queryKey: keys.run(runId) });
  }, [qc, runId]);
  useRigSocketEffects(rigId, { event: onEvent });

  const events = useMemo(
    () => mergeRunEvents(detail.data?.events ?? [], live.events.filter((e) => e.runId === runId)),
    [detail.data, live.events, runId],
  );

  if (detail.error) return <ErrorNote error={detail.error} action="Loading the run" />;
  if (!detail.data) return <p className="muted">Loading…</p>;
  const { run } = detail.data as RunDetail;
  const rig = rigs.data?.rigs.find((r) => r.id === run.rigId);
  const status = live.status ?? rig?.status;
  const title = run.prompt ?? (run.recipeId ? `Recipe ${run.recipeId} v${run.recipeVersion ?? "?"}` : run.id);

  return (
    <section className="run-page">
      <header className="page-head">
        <div>
          <p className="legend">
            <Link to={`/rigs/${encodeURIComponent(run.rigId)}`}>{rig?.name ?? run.rigId}</Link> / {KIND_LABEL[run.kind]}
          </p>
          <h1>{title}</h1>
          <p className="run-meta small">
            <span className="run-status" data-status={run.status}>{run.status.replace("_", " ")}</span>
            <span className="mono">{run.id}</span>
            <span>started {formatTime(run.startedAt)}</span>
            {run.endedAt ? <span>took {formatDuration(run.endedAt - run.startedAt)}</span> : null}
            {run.recipeId ? <Link to={`/recipes/${encodeURIComponent(run.recipeId)}`}>Open recipe</Link> : null}
          </p>
        </div>
        {rigId ? <span className="socket" data-connected={live.connected}>{live.connected ? "Live" : "Reconnecting…"}</span> : null}
      </header>
      <Timeline run={run} events={events} />
      {status ? <RigDock rigId={run.rigId} status={status} /> : null}
    </section>
  );
}
