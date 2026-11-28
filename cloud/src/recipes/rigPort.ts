// Lane R. How recipe runs reach the rig: the rig's DeviceHub over DO RPC (lane C's cloud/src/hub/client.ts).
import type { ApprovalState, HubClient, RigStatus, RunEvent } from "@phonepilot/contracts";
import type { Env } from "../env.js";
import { DoHubClient, hubFor } from "../hub/client.js";

export interface RigPort {
  hub: HubClient;
  status(): Promise<RigStatus>;
  emit(ev: RunEvent): Promise<void>;
  createApproval(summary: string, frameKey: string | null): Promise<string>;
  /** Long-polls up to waitMs; returns the current state. */
  waitApproval(approvalId: string, waitMs: number): Promise<ApprovalState>;
  /** Frees the rig if this run still holds it. */
  releaseRun(): Promise<void>;
}

/** Max approval summary length (CreateApprovalRequest). */
const SUMMARY_MAX = 300;

export function hubRigPort(env: Env, rigId: string, runId: string): RigPort {
  const stub = hubFor(env, rigId);
  return {
    hub: new DoHubClient(stub, runId),
    status: async () => (await stub.status()) as RigStatus,
    emit: async (ev) => {
      await stub.appendRunEvent(runId, ev);
    },
    createApproval: async (summary, frameKey) =>
      (await stub.createApproval({ runId, rigId, summary: summary.slice(0, SUMMARY_MAX), frameKey })).approvalId,
    waitApproval: async (approvalId, waitMs) => (await stub.waitApproval(approvalId, waitMs)).status,
    releaseRun: () => stub.releaseRun(runId),
  };
}
