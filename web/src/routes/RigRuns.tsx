import type { RigStatus } from "@esp-auto/contracts";
import { Link } from "react-router";
import { useRuns } from "../api";
import { ErrorNote } from "../components/ErrorNote";
import { Card } from "../components/Card";
import { Lamp } from "../components/Lamp";
import { STATUS_LAMP } from "../components/LiveRun";
import { formatAgo } from "../format";

/** Recent runs on one rig. */
export function RigRuns({ rigId }: { rigId: string; status: RigStatus }) {
  const runs = useRuns(rigId);
  return (
    <Card aria-label="Runs" title="Runs">
      <ErrorNote error={runs.error} action="Loading runs" />
      {runs.data?.runs.length === 0 ? <p className="empty">No runs on this rig yet.</p> : null}
      <ul className="run-list">
        {runs.data?.runs.map((r) => (
          <li key={r.id}>
            <Link to={`/runs/${encodeURIComponent(r.id)}`} className="run-row">
              <Lamp state={STATUS_LAMP[r.status]} className="run-status">{r.status.replace("_", " ")}</Lamp>
              <span className="run-title">{r.prompt ?? (r.recipeId ? `Recipe ${r.recipeId} v${r.recipeVersion}` : r.id)}</span>
              <span className="muted run-when">{formatAgo(r.startedAt)}</span>
            </Link>
          </li>
        ))}
      </ul>
    </Card>
  );
}
