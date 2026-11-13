import { APPROVAL_TTL_MS, type Approval, type ApprovalDecision } from "@esp-auto/contracts";
import { useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { useDecideApproval } from "../api";
import { ErrorNote } from "./ErrorNote";
import { FrameWithMarker } from "./FrameWithMarker";

/** Approve is held back briefly after a card appears, so a tap aimed at something else can't land on it. */
export const approvalTiming = { armMs: 1500 };

type Decision = ApprovalDecision["decision"];
const STATE_LABEL = { pending: "Waiting for you", approved: "Approved", denied: "Denied", expired: "Expired" } as const;

function useNow(active: boolean, everyMs = 1000) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const t = setInterval(() => setNow(Date.now()), everyMs);
    return () => clearInterval(t);
  }, [active, everyMs]);
  return now;
}

function mmss(ms: number) {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/** `compact` drops the screenshot, for places that already show the phone's screen beside the card. */
export function ApprovalCard({ approval, rigName, compact }: { approval: Approval; rigName?: string; compact?: boolean }) {
  const decide = useDecideApproval();
  const sent = useRef(false);
  const [chosen, setChosen] = useState<Decision | null>(null);
  const [armed, setArmed] = useState(approvalTiming.armMs <= 0);
  const now = useNow(approval.status === "pending" && !decide.data);

  useEffect(() => {
    if (armed) return;
    const t = setTimeout(() => setArmed(true), approvalTiming.armMs);
    return () => clearTimeout(t);
  }, [armed]);

  const expiresAt = approval.createdAt + APPROVAL_TTL_MS;
  const server = decide.data ?? approval;
  const state = server.status === "pending" && now >= expiresAt ? "expired" : server.status;
  const open = state === "pending";

  const send = (decision: Decision) => {
    // A ref, not state: two clicks in one frame both run before a re-render could disable the button.
    if (sent.current) return;
    sent.current = true;
    setChosen(decision);
    decide.mutate({ id: approval.id, decision }, { onError: () => { sent.current = false; setChosen(null); } });
  };

  return (
    <article className="approval" aria-label={approval.summary} data-state={state} data-compact={compact || undefined}>
      {compact ? null : <div className="approval-frame">
        {approval.frameKey ? (
          <FrameWithMarker frameKey={approval.frameKey} w={460} h={1024} alt={`Screen when the agent asked: ${approval.summary}`} />
        ) : (
          <div className="device-blank small">No screen attached</div>
        )}
      </div>}
      <div className="approval-body">
        <p className="legend">
          {rigName ?? approval.rigId} · <Link to={`/runs/${encodeURIComponent(approval.runId)}`}>{approval.runId}</Link>
        </p>
        <h2 className="approval-summary">{approval.summary}</h2>
        <p role="status" className="approval-state" data-state={state}>
          {STATE_LABEL[state]}
          {open ? <span className="mono"> · expires in {mmss(expiresAt - now)}, then denied</span> : null}
        </p>
        <ErrorNote error={decide.error} action="Sending your decision" />
      </div>
      {open ? (
          <div className="approval-actions">
            <button type="button" className="btn-deny" disabled={chosen !== null} onClick={() => send("denied")}>
              {chosen === "denied" ? "Denying…" : "Deny"}
            </button>
            <button type="button" className="btn-approve" data-armed={armed} disabled={!armed || chosen !== null}
              onClick={() => send("approved")} aria-label="Approve">
              <span className="btn-approve-fill" style={{ animationDuration: `${approvalTiming.armMs}ms` }} aria-hidden />
              <span className="btn-approve-label">{chosen === "approved" ? "Approving…" : "Approve"}</span>
            </button>
          </div>
      ) : null}
    </article>
  );
}
