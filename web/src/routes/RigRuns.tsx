import type { RigStatus } from "@esp-auto/contracts";
import { Link } from "react-router";
import { useRuns } from "../api";
import { ErrorNote } from "../components/ErrorNote";
import { formatAgo } from "../format";

/** Recent runs on one rig. */
export function RigRuns({ rigId }: { rigId: string; status: RigStatus }) {
  const runs = useRuns(rigId);
  return (
    <section className="panel" aria-label="Runs">
      <h2 className="panel-title">Runs</h2>
      <ErrorNote error={runs.error} action="Loading runs" />
      {runs.data?.runs.length === 0 ? <p className="empty">No runs on this rig yet.</p> : null}
      <ul className="run-list">
        {runs.data?.runs.map((r) => (
          <li key={r.id}>
            <Link to={`/runs/${encodeURIComponent(r.id)}`} className="run-row">
              <span className="run-status" data-status={r.status}>{r.status.replace("_", " ")}</span>
              <span className="run-title">{r.prompt ?? (r.recipeId ? `Recipe ${r.recipeId} v${r.recipeVersion}` : r.id)}</span>
              <span className="small muted">{formatAgo(r.startedAt)}</span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
