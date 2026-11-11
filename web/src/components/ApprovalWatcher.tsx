import type { StoredRunEvent } from "@esp-auto/contracts";
import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect } from "react";
import { useApprovals, useRigs } from "../api";
import { useRigSocketEffects } from "../ws";

/** Keeps every rig's socket open and refreshes approvals the moment one is asked for or decided. */
export function ApprovalWatcher() {
  const rigs = useRigs();
  const pending = useApprovals("pending");
  const count = pending.data?.approvals.length ?? 0;
  useEffect(() => {
    document.title = count > 0 ? `(${count}) Approval needed · esp-auto` : "esp-auto";
  }, [count]);
  return <>{rigs.data?.rigs.map((r) => <RigApprovalFeed key={r.id} rigId={r.id} />)}</>;
}

function RigApprovalFeed({ rigId }: { rigId: string }) {
  const qc = useQueryClient();
  const onEvent = useCallback((e: StoredRunEvent) => {
    if (e.event.type === "approval") void qc.invalidateQueries({ queryKey: ["approvals"] });
  }, [qc]);
  useRigSocketEffects(rigId, { event: onEvent });
  return null;
}
