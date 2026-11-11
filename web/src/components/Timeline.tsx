import type { Run, StoredRunEvent } from "@esp-auto/contracts";
import { useState } from "react";
import { Link } from "react-router";
import { buildTimeline, describeAction, describeCommand } from "../timeline";
import { FrameWithMarker } from "./FrameWithMarker";

const OUTCOME_LABEL = { succeeded: "Succeeded", failed: "Failed", cancelled: "Cancelled" } as const;

/** A run's events in seq order. Device commands are folded away unless asked for. */
export function Timeline({ run, events }: { run: Run; events: StoredRunEvent[] }) {
  const [showCommands, setShowCommands] = useState(false);
  const items = buildTimeline(events).filter((i) => showCommands || i.stored.event.type !== "command");
  const commandCount = events.filter((e) => e.event.type === "command").length;
  return (
    <section className="timeline-wrap" aria-label="Run timeline">
      <div className="timeline-head">
        <h2 className="panel-title">Timeline</h2>
        {commandCount > 0 ? (
          <label className="toggle small">
            <input type="checkbox" checked={showCommands} onChange={(e) => setShowCommands(e.target.checked)} />
            Device commands ({commandCount})
          </label>
        ) : null}
      </div>
      {items.length === 0 ? <p className="empty">Nothing has happened yet.</p> : null}
      <ol className="timeline" aria-label="Timeline">
        {items.map(({ stored, marker }) => {
          const e = stored.event;
          const t = `+${((stored.ts - run.startedAt) / 1000).toFixed(1)}s`;
          return (
            <li key={stored.seq} data-seq={stored.seq} data-kind={e.type} className="tl-item"
              data-ok={"ok" in e ? String(e.ok) : undefined}>
              <span className="tl-gutter">
                <span className="tl-seq mono">{stored.seq}</span>
                <span className="tl-t mono">{t}</span>
              </span>
              <div className="tl-body">
                {e.type === "status" ? <p className="tl-status">Status <b>{e.status.replace("_", " ")}</b></p> : null}
                {e.type === "agent_text" ? <p className="tl-text">{e.text}</p> : null}
                {e.type === "action" ? (
                  <p className="tl-action">
                    <span className="tl-op mono">{e.action.op}</span>
                    <span>{describeAction(e.action)}</span>
                    {e.ok ? <span className="tl-ok">ok</span> : <code className="error-code">{e.error ?? "failed"}</code>}
                    {e.detail ? <span className="small muted">{e.detail}</span> : null}
                  </p>
                ) : null}
                {e.type === "command" ? (
                  <p className="tl-command mono small">
                    {describeCommand(e.cmd)} · {e.ack.ok ? `ack ${e.ack.durMs} ms` : <code className="error-code">{e.ack.err ?? "nack"}</code>}
                  </p>
                ) : null}
                {e.type === "frame" ? (
                  <div className="tl-frame">
                    <FrameWithMarker frameKey={e.frameKey} w={e.w} h={e.h} marker={marker} alt={`Screen after step ${stored.seq}`} />
                  </div>
                ) : null}
                {e.type === "approval" ? (
                  <p className="tl-approval" data-status={e.status}>
                    <span className="tl-op">Approval {e.status}</span>
                    <span>{e.summary}</span>
                    {e.status === "pending" ? <Link to="/approvals" className="btn btn-small">Review</Link> : null}
                  </p>
                ) : null}
                {e.type === "recipe_step" ? (
                  <p className="tl-action">
                    <span className="tl-op mono">step {e.index + 1}</span>
                    {e.ok ? <span className="tl-ok">ok</span> : <code className="error-code">{e.error ?? "failed"}</code>}
                  </p>
                ) : null}
                {e.type === "done" ? (
                  <div role="status" aria-label="Outcome" className="tl-done" data-outcome={e.outcome}>
                    <span className="tl-done-label">{OUTCOME_LABEL[e.outcome]}</span>
                    <p>{e.summary}</p>
                  </div>
                ) : null}
              </div>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
