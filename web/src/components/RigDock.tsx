import type { RigStatus } from "@esp-auto/contracts";
import { useCallback } from "react";
import { Link } from "react-router";
import { useResume, useStop } from "../api";
import { ErrorNote } from "./ErrorNote";
import { GuardedStop } from "./GuardedStop";
import { PHASE_LABEL, rigPhase } from "./StatusBadge";

/** Pinned to the bottom of the viewport on every screen width, so the kill switch is always in reach. */
export function RigDock({ rigId, status }: { rigId: string; status: RigStatus }) {
  const stop = useStop(rigId);
  const resume = useResume(rigId);
  const phase = rigPhase(status);
  const onStop = useCallback(() => stop.mutate(), [stop]);
  return (
    <aside className="dock" aria-label="Rig controls">
      <div className="dock-state">
        <span role="status" aria-label="Rig state" className="phase phase-lg" data-phase={phase}>{PHASE_LABEL[phase]}</span>
        {status.activeRunId ? <Link className="mono small" to={`/runs/${encodeURIComponent(status.activeRunId)}`}>{status.activeRunId}</Link> : null}
        <ErrorNote error={stop.error ?? resume.error} action={stop.error ? "Stop" : "Resume"} />
      </div>
      <div className="dock-actions">
        {status.paused ? (
          <button type="button" className="btn" onClick={() => resume.mutate()} disabled={resume.isPending}>Resume</button>
        ) : null}
        <GuardedStop onStop={onStop} pending={stop.isPending} />
      </div>
    </aside>
  );
}
