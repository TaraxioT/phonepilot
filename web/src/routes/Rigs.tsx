import type { Rig, RigStatus } from "@esp-auto/contracts";
import { useState } from "react";
import { Link } from "react-router";
import { useDeleteRig, useRigs, useRuns } from "../api";
import { AddPhone } from "../components/AddPhone";
import { ErrorNote } from "../components/ErrorNote";
import { SecondaryButton } from "../components/SecondaryButton";
import { PhaseTag, StatusBadge } from "../components/StatusBadge";
import { activePlatform, boardEverConnected, formatAgo, rigLabel } from "../format";

export function Rigs() {
  const rigs = useRigs();

  return (
    <section className="stack">
      <header className="page-head">
        <div>
          <p className="legend">Your phones</p>
          <h1>Phones</h1>
        </div>
      </header>

      <AddPhone />

      <ErrorNote error={rigs.error} action="Loading phones" />
      {rigs.data && rigs.data.rigs.length === 0 ? (
        <p className="empty">No phones yet. Add one and scan the code with the phone's camera.</p>
      ) : null}
      <ul className="rig-grid">
        {rigs.data?.rigs.map((r) => (
          <li key={r.id}>
            <article className="rig-card" aria-label={r.name}>
              <Link to={`/rigs/${encodeURIComponent(r.id)}`} className="rig-card-link">
                <span className="rig-card-top">
                  <span className="legend">{activePlatform(r.platform, r.status) === "ios" ? "iOS" : "Android"}</span>
                  <PhaseTag status={r.status} />
                </span>
                <h2 className="card-title">{rigLabel(r.name, r.status)}</h2>
                <StatusBadge status={r.status} />
                <span className="rig-meta">
                  {r.id}
                  {r.status.bridge.lastSeen ? ` · seen ${formatAgo(r.status.bridge.lastSeen)}` : ""}
                </span>
              </Link>
              {boardEverConnected(r.status) ? null : <RemoveStray rig={r} />}
            </article>
          </li>
        ))}
      </ul>
    </section>
  );
}

/**
 * A phone whose board never connected and that has no runs (e.g. made by an Add phone meant for an existing board)
 * can be removed: Remove, confirm, DELETE /api/rigs/:rigId. The hub re-checks both and answers 409 otherwise.
 */
function RemoveStray({ rig }: { rig: Rig & { status: RigStatus } }) {
  const runs = useRuns(rig.id);
  const remove = useDeleteRig();
  const [confirming, setConfirming] = useState(false);
  if (!runs.data || runs.data.runs.length > 0) return null;
  const name = rigLabel(rig.name, rig.status);

  return (
    <div className="stray-remove">
      {confirming ? (
        <div className="phone-confirm" role="group" aria-label={`Remove ${name}`}>
          <p>No board ever connected to {name} and it has no tasks, so nothing is lost. Its pairing code stops working.</p>
          <div className="actions">
            <SecondaryButton onClick={() => remove.mutate(rig.id)} disabled={remove.isPending}>
              {remove.isPending ? "Removing…" : `Remove ${name}`}
            </SecondaryButton>
            <SecondaryButton onClick={() => { setConfirming(false); remove.reset(); }} disabled={remove.isPending}>Cancel</SecondaryButton>
          </div>
          <ErrorNote error={remove.error} action="Removing the phone" />
        </div>
      ) : (
        <SecondaryButton compact onClick={() => setConfirming(true)} aria-label={`Remove ${name}`}>Remove</SecondaryButton>
      )}
    </div>
  );
}
