import { Link } from "react-router";
import { useRigs } from "../api";
import { AddPhone } from "../components/AddPhone";
import { ErrorNote } from "../components/ErrorNote";
import { PhaseTag, StatusBadge } from "../components/StatusBadge";
import { activePlatform, formatAgo, rigLabel } from "../format";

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
            </article>
          </li>
        ))}
      </ul>
    </section>
  );
}
