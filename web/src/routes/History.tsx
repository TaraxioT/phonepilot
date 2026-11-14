// History: every task and routine, newest first, with the phone it ran on (its name when it ran, kept after the phone
// is removed) and its answer. A task opens its full record.
import { Link } from "react-router";
import { useRecipes, useRuns } from "../api";
import { PageHead } from "../components/Page";
import { Stamp, type StampState } from "../components/ui";
import { errorText } from "../errors";
import { formatDuration, formatWhen } from "../format";

export const RUN_STATUS: Record<string, { label: string; stamp: StampState }> = {
  queued: { label: "Starting", stamp: "current" },
  running: { label: "Working", stamp: "current" },
  waiting_approval: { label: "Needs you", stamp: "needs" },
  succeeded: { label: "Done", stamp: "done" },
  failed: { label: "Stopped", stamp: "failed" },
  cancelled: { label: "Stopped by you", stamp: "skipped" },
};

export function useTaskTitle() {
  const recipes = useRecipes();
  return (run: { prompt: string | null; recipeId: string | null }) =>
    run.prompt ?? `Routine: ${recipes.data?.recipes.find((r) => r.id === run.recipeId)?.name ?? "a saved routine"}`;
}

export function History() {
  const runs = useRuns();
  const title = useTaskTitle();
  return (
    <div className="page">
      <PageHead title="History" sub="Everything the AI did" />
      <div className="page-body">
        {runs.error ? <p className="inline-error" role="alert">{errorText(runs.error)}</p> : null}
        {runs.data?.runs.length === 0 ? <p className="empty">No tasks yet. Pick a phone and tell the AI what to do.</p> : null}
        <ol className="history" aria-label="History">
          {runs.data?.runs.map((run) => {
            const st = RUN_STATUS[run.status]!;
            return (
              <li key={run.id}>
                <Link to={`/tasks/${encodeURIComponent(run.id)}`} className="history-row" aria-label={title(run)} data-status={run.status}>
                  <Stamp state={st.stamp} />
                  <span className="history-main">
                    <span className="history-title">{title(run)}</span>
                    {run.summary ? <span className="history-answer">{run.summary}</span> : null}
                  </span>
                  <span className="history-meta">
                    <span className="history-phone">{run.phoneName ?? "A removed phone"}</span>
                    <span>{st.label}</span>
                    <span>{formatWhen(run.startedAt)}{run.endedAt ? ` · ${formatDuration(run.endedAt - run.startedAt)}` : ""}</span>
                  </span>
                </Link>
              </li>
            );
          })}
        </ol>
      </div>
    </div>
  );
}
