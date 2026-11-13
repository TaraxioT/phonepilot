import type { RunDetail } from "@esp-auto/contracts";
import { Link, useParams } from "react-router";
import { useRigs } from "../api";
import { ErrorNote } from "../components/ErrorNote";
import { RigDock } from "../components/RigDock";
import { Lamp } from "../components/Lamp";
import { STATUS_LAMP } from "../components/LiveRun";
import { Timeline } from "../components/Timeline";
import { formatDuration, formatTime } from "../format";
import { useLiveRun, useRunTitle } from "../live";

const KIND_LABEL = { agent: "Task", recipe: "Routine run", repair: "Repair run" } as const;

export function Run() {
  const runId = useParams().runId!;
  const { detail, events, live } = useLiveRun(runId);
  const rigs = useRigs();
  const titleOf = useRunTitle();
  const rigId = detail.data?.run.rigId ?? null;

  if (detail.error) return <ErrorNote error={detail.error} action="Loading the run" />;
  if (!detail.data) return <p className="muted">Loading…</p>;
  const { run } = detail.data as RunDetail;
  const rig = rigs.data?.rigs.find((r) => r.id === run.rigId);
  const status = live.status ?? rig?.status;
  const title = titleOf(run);

  return (
    <section className="run-page">
      <header className="page-head">
        <div>
          <p className="legend crumbs">
            <Link to={`/rigs/${encodeURIComponent(run.rigId)}`}>{rig?.name ?? run.rigId}</Link> / {KIND_LABEL[run.kind]}
          </p>
          <h1>{title}</h1>
          <p className="run-meta">
            <Lamp state={STATUS_LAMP[run.status]} className="run-status">{run.status.replace("_", " ")}</Lamp>
            <span className="mono">{run.id}</span>
            <span>started {formatTime(run.startedAt)}</span>
            {run.endedAt ? <span>took {formatDuration(run.endedAt - run.startedAt)}</span> : null}
            {run.recipeId ? <Link to={`/recipes/${encodeURIComponent(run.recipeId)}`}>Open routine</Link> : null}
          </p>
        </div>
        {rigId ? <Lamp state={live.connected ? "ok" : "off"} className="socket">{live.connected ? "Live" : "Reconnecting…"}</Lamp> : null}
      </header>
      <Timeline run={run} events={events} />
      {status ? <RigDock rigId={run.rigId} status={status} /> : null}
    </section>
  );
}
