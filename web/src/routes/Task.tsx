// One task's full record: every step in order with its screenshot and taps, and how it ended. Live while it runs.
import type { ReactNode } from "react";
import { Link, useParams } from "react-router";
import { useRun } from "../api";
import { PageHead } from "../components/Page";
import { ScreenFrame } from "../components/Screen";
import { Stamp } from "../components/ui";
import { errorText } from "../errors";
import { formatDuration, formatWhen } from "../format";
import { mergeRunEvents, useLiveEvents } from "../live";
import { describeAction, describeError, taskView } from "../timeline";
import { RUN_STATUS, useTaskTitle } from "./History";

const KIND = { agent: "Task", recipe: "Routine", repair: "Routine repair" } as const;

export function Task() {
  const runId = useParams().runId!;
  const detail = useRun(runId);
  const live = useLiveEvents(runId);
  const title = useTaskTitle();
  if (detail.error) return <div className="page"><PageHead title="Task" back="/history" /><p className="inline-error" role="alert">{errorText(detail.error)}</p></div>;
  if (!detail.data) return <div className="page" aria-busy="true" />;
  const { run } = detail.data;
  const events = mergeRunEvents(detail.data.events, live);
  const markers = new Map(taskView(events).shots.map((s) => [s.seq, s.markers]));
  const done = events.find((e) => e.event.type === "done")?.event;
  const status = done?.type === "done" ? done.outcome : run.status;
  const st = RUN_STATUS[status]!;
  let step = 0;

  return (
    <div className="page">
      <PageHead title={title(run)} sub={`${KIND[run.kind]} on ${run.phoneName ?? "a removed phone"}`} back="/history" />
      <div className="page-body">
        <p className="task-meta">
          <Stamp state={st.stamp} /> <span>{st.label}</span>
          <span>Started {formatWhen(run.startedAt)}</span>
          {run.endedAt ? <span>Took {formatDuration(run.endedAt - run.startedAt)}</span> : null}
          {run.phoneId ? <Link to={`/phones/${encodeURIComponent(run.phoneId)}`}>Open {run.phoneName ?? "the phone"}</Link> : null}
          {run.recipeId ? <Link to={`/routines/${encodeURIComponent(run.recipeId)}`}>Open the routine</Link> : null}
        </p>
        <ol className="record" aria-label="Timeline">
          {events.map((stored) => {
            const e = stored.event;
            const t = `+${((stored.ts - run.startedAt) / 1000).toFixed(1)}s`;
            let body: ReactNode = null;
            if (e.type === "agent_text") body = <p className="record-words">{e.text}</p>;
            else if (e.type === "action") {
              step++;
              body = (
                <p className="record-step">
                  <Stamp state={e.ok ? "done" : "failed"} />
                  <span>{describeAction(e.action)}</span>
                  {e.ok ? null : <span className="record-error">{describeError(e.error)}</span>}
                </p>
              );
            } else if (e.type === "recipe_step") {
              step = e.index + 1;
              body = (
                <p className="record-step">
                  <Stamp state={e.ok ? "done" : "failed"} />
                  <span>Step {e.index + 1}</span>
                  {e.ok ? null : <span className="record-error">{describeError(e.error)}</span>}
                </p>
              );
            } else if (e.type === "frame") {
              body = (
                <ScreenFrame frameKey={e.frameKey} w={e.w} h={e.h} markers={markers.get(stored.seq) ?? []}
                  alt={step ? `Screen after step ${step}` : "Screen before the first step"} className="record-shot" />
              );
            } else if (e.type === "approval") body = <p className="record-words">{e.summary}</p>;
            else if (e.type === "done") {
              body = (
                <div role="status" aria-label="Outcome" className="record-done" data-outcome={e.outcome}>
                  <span className="label">{RUN_STATUS[e.outcome]!.label}</span>
                  <p>{e.summary}</p>
                </div>
              );
            }
            if (!body) return null;
            return (
              <li key={stored.seq} className="record-item" data-kind={e.type} data-seq={stored.seq}>
                <span className="record-t mono">{t}</span>
                <div className="record-body">{body}</div>
              </li>
            );
          })}
        </ol>
        {events.length === 0 ? <p className="empty">Nothing has happened yet.</p> : null}
      </div>
    </div>
  );
}
