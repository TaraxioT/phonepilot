import { useApprovals, useRigs } from "../api";
import { ApprovalCard } from "../components/ApprovalCard";
import { ErrorNote } from "../components/ErrorNote";

export function Approvals() {
  const pending = useApprovals("pending");
  const all = useApprovals();
  const rigs = useRigs();
  const name = (rigId: string) => rigs.data?.rigs.find((r) => r.id === rigId)?.name;
  const list = [...(pending.data?.approvals ?? [])].sort((a, b) => a.createdAt - b.createdAt);
  const pendingIds = new Set(list.map((a) => a.id));
  const decided = (all.data?.approvals ?? [])
    .filter((a) => a.status !== "pending" && !pendingIds.has(a.id))
    .sort((a, b) => (b.decidedAt ?? b.createdAt) - (a.decidedAt ?? a.createdAt))
    .slice(0, 10);
  return (
    <section className="stack">
      <header className="page-head">
        <div>
          <p className="legend">Before irreversible taps</p>
          <h1>Approvals</h1>
        </div>
      </header>
      <p className="muted lede">
        The agent stops before tapping anything like Send, Pay or Delete and waits here. Anything you don't answer within
        10 minutes is denied.
      </p>
      <ErrorNote error={pending.error} action="Loading approvals" />
      {pending.data && list.length === 0 ? <p className="empty">Nothing is waiting for you.</p> : null}
      <div className="approval-list">
        {list.map((a) => <ApprovalCard key={a.id} approval={a} rigName={name(a.rigId)} />)}
      </div>
      {decided.length > 0 ? (
        <section className="stack" aria-label="Decided">
          <h2 className="panel-title">Decided</h2>
          <div className="approval-list approval-list-past">
            {decided.map((a) => <ApprovalCard key={a.id} approval={a} rigName={name(a.rigId)} />)}
          </div>
        </section>
      ) : null}
    </section>
  );
}
