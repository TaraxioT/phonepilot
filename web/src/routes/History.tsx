import { Link } from "react-router";
import { useRigs, useRuns } from "../api";
import { ErrorNote } from "../components/ErrorNote";
import { Lamp } from "../components/Lamp";
import { STATUS_LAMP } from "../components/LiveRun";
import { SecondaryButton } from "../components/SecondaryButton";
import { formatAgo, formatDuration } from "../format";
import { useRunTitle } from "../live";
import type { AskState } from "./Home";

const STATUS_LABEL = {
  queued: "Starting", running: "Running", waiting_approval: "Waiting",
  succeeded: "Done", failed: "Couldn’t finish", cancelled: "Stopped",
} as const;

/** Every task and routine run, newest first, each with its answer. */
export function History() {
  const runs = useRuns();
  const rigs = useRigs();
  const titleOf = useRunTitle();
  const rigName = (id: string) => rigs.data?.rigs.find((r) => r.id === id)?.name ?? id;

  return (
    <section className="stack narrow">
      <header className="page-head">
        <div>
          <p className="legend">Everything your phones did</p>
          <h1>History</h1>
        </div>
      </header>
      <ErrorNote error={runs.error} action="Loading history" />
      {runs.data?.runs.length === 0 ? <p className="empty">No tasks yet. <Link to="/">Give your phone one.</Link></p> : null}
      <ol className="history" aria-label="History">
        {runs.data?.runs.map((run) => (
          <li key={run.id}>
            <article className="history-item" aria-label={titleOf(run)} data-status={run.status}>
              <Link to={`/runs/${encodeURIComponent(run.id)}`} className="history-link">
                <span className="history-title">{titleOf(run)}</span>
                <span className="history-meta">
                  <Lamp state={STATUS_LAMP[run.status]}>{STATUS_LABEL[run.status]}</Lamp>
                  <span>{rigName(run.rigId)}</span>
                  <span>{formatAgo(run.startedAt)}</span>
                  {run.endedAt ? <span>{formatDuration(run.endedAt - run.startedAt)}</span> : null}
                  {run.kind !== "agent" ? <span>{run.kind === "recipe" ? "Routine" : "Repair"}</span> : null}
                </span>
                {run.summary ? <span className="history-answer">{run.summary}</span> : null}
              </Link>
              {run.prompt ? (
                <SecondaryButton compact className="history-again" aria-label={`Ask again: ${run.prompt}`}
                  to="/" state={{ rig: run.rigId, task: run.prompt } satisfies AskState}>
                  Ask again
                </SecondaryButton>
              ) : null}
            </article>
          </li>
        ))}
      </ol>
    </section>
  );
}
