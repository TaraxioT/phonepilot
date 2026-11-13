import type { StoredRunEvent } from "@esp-auto/contracts";
import { useEffect, useState } from "react";
import { Link } from "react-router";
import { useApprovals } from "../api";
import { formatAgo, formatDuration } from "../format";
import { ACTIVE_STATUSES, useLiveRun, useRunTitle } from "../live";
import { buildTimeline, describeAction } from "../timeline";
import { ApprovalCard } from "./ApprovalCard";
import { ErrorNote } from "./ErrorNote";
import { FrameWithMarker } from "./FrameWithMarker";

const STATUS_LABEL = {
  queued: "Starting…", running: "Working…", waiting_approval: "Waiting for you",
  succeeded: "Done", failed: "Couldn’t finish", cancelled: "Stopped",
} as const;
const APPROVAL_STEP = { pending: "Asked you", approved: "You approved", denied: "You denied", expired: "No answer in time" } as const;
const ANSWER_LABEL = { succeeded: "Answer", failed: "Couldn’t finish", cancelled: "Stopped" } as const;

function useTick(active: boolean) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [active]);
  return now;
}

/** The steps worth reading while a task runs: what the agent said and did, and the approvals it asked for. */
function Step({ e }: { e: StoredRunEvent }) {
  const ev = e.event;
  switch (ev.type) {
    case "agent_text":
      return <li className="step step-say" data-kind="agent_text">{ev.text}</li>;
    case "action":
      return (
        <li className="step" data-kind="action" data-ok={String(ev.ok)}>
          <span>{describeAction(ev.action)}</span>
          {ev.ok ? null : <code className="error-code">{ev.error ?? "failed"}</code>}
        </li>
      );
    case "recipe_step":
      return (
        <li className="step" data-kind="recipe_step" data-ok={String(ev.ok)}>
          <span>Step {ev.index + 1}</span>
          {ev.ok ? null : <code className="error-code">{ev.error ?? "failed"}</code>}
        </li>
      );
    case "approval":
      return <li className="step step-approval" data-kind="approval" data-status={ev.status}>{APPROVAL_STEP[ev.status]}: {ev.summary}</li>;
    default:
      return null;
  }
}

/** One task as it happens: the latest screenshot, the steps, any approval it waits on, and the answer at the end. */
export function LiveRun({ runId, rigName }: { runId: string; rigName?: string }) {
  const { detail, events } = useLiveRun(runId);
  const titleOf = useRunTitle();
  const pending = useApprovals("pending");
  const run = detail.data?.run;
  const active = !!run && ACTIVE_STATUSES.has(run.status);
  const now = useTick(active);

  if (detail.error) return <ErrorNote error={detail.error} action="Loading the task" />;
  if (!run) return <p className="muted">Loading the task…</p>;

  const items = buildTimeline(events);
  const lastFrame = [...items].reverse().find((i) => i.stored.event.type === "frame");
  const done = [...events].reverse().find((e) => e.event.type === "done")?.event;
  const answer = done?.type === "done" ? done : null;
  const approvals = (pending.data?.approvals ?? []).filter((a) => a.runId === runId);
  const steps = events.filter((e) => ["agent_text", "action", "recipe_step", "approval"].includes(e.event.type));
  // The socket can deliver "done" before the run row is refetched: trust the event.
  const status = answer ? answer.outcome : run.status;

  return (
    <section className="live" aria-label="Task" data-status={status}>
      <header className="live-head">
        <p className="legend">
          {active && !answer ? "Now" : "Last task"}{rigName ? ` · ${rigName}` : ""}
        </p>
        <h2 className="live-title">{titleOf(run)}</h2>
        <p className="live-meta small">
          <span className="live-status" data-status={status}>{STATUS_LABEL[status]}</span>
          <span className="muted">
            {run.endedAt ? `took ${formatDuration(run.endedAt - run.startedAt)} · ${formatAgo(run.endedAt, now)}`
              : `${formatDuration(now - run.startedAt)}`}
          </span>
          <Link to={`/runs/${encodeURIComponent(run.id)}`} className="small">Full timeline</Link>
        </p>
      </header>

      {approvals.map((a) => <ApprovalCard key={a.id} approval={a} rigName={rigName} compact />)}

      {answer ? (
        <div role="status" aria-label="Answer" className="answer" data-outcome={answer.outcome}>
          <span className="answer-label">{ANSWER_LABEL[answer.outcome]}</span>
          <p className="answer-text">{answer.summary}</p>
        </div>
      ) : null}

      <div className="live-grid">
        <div className="live-screen">
          {lastFrame && lastFrame.stored.event.type === "frame" ? (
            <FrameWithMarker frameKey={lastFrame.stored.event.frameKey} w={lastFrame.stored.event.w} h={lastFrame.stored.event.h}
              marker={lastFrame.marker} alt="Latest screenshot of the phone" />
          ) : (
            <div className="device-blank small">{active ? "The first screenshot shows up here." : "No screenshot for this task."}</div>
          )}
        </div>
        <div className="live-steps">
          <ol className="steps-live" aria-label="Steps" aria-live="polite">
            {steps.map((e) => <Step key={e.seq} e={e} />)}
            {active && !answer ? <li className="step step-working" aria-hidden>{STATUS_LABEL[run.status]}</li> : null}
          </ol>
          {steps.length === 0 && !active ? <p className="empty small">No steps were recorded.</p> : null}
        </div>
      </div>
    </section>
  );
}
