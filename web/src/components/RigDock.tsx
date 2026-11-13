import type { RigStatus } from "@esp-auto/contracts";
import { useCallback } from "react";
import { Link } from "react-router";
import { useResume, useStop } from "../api";
import { ErrorNote } from "./ErrorNote";
import { GuardedButton } from "./GuardedButton";
import { Lamp } from "./Lamp";
import { SecondaryButton } from "./SecondaryButton";
import { PHASE_LABEL, PHASE_LAMP, rigPhase } from "./StatusBadge";

/** Pinned to the bottom of the viewport on every screen width, so Stop is always in reach. */
export function RigDock({ rigId, status }: { rigId: string; status: RigStatus }) {
  const stop = useStop(rigId);
  const resume = useResume(rigId);
  const phase = rigPhase(status);
  const onStop = useCallback(() => stop.mutate(), [stop]);
  return (
    <aside className="dock" aria-label="Rig controls">
      <div className="dock-inner">
        <div className="dock-state">
          <Lamp state={PHASE_LAMP[phase]} role="status" label="Rig state" className="dock-lamp">{PHASE_LABEL[phase]}</Lamp>
          {status.activeRunId ? <Link className="mono dock-run" to={`/runs/${encodeURIComponent(status.activeRunId)}`}>{status.activeRunId}</Link> : null}
        </div>
        <div className="dock-actions">
          {status.paused ? (
            <SecondaryButton onClick={() => resume.mutate()} disabled={resume.isPending}>Resume</SecondaryButton>
          ) : null}
          <GuardedButton onConfirm={onStop} pending={stop.isPending} legend="Stop" coverLabel="Lift cover to stop"
            confirmLabel="Stop rig" confirmText="Stop now" pendingText="Stopping…" />
        </div>
        <ErrorNote error={stop.error ?? resume.error} action={stop.error ? "Stop" : "Resume"} />
      </div>
    </aside>
  );
}
