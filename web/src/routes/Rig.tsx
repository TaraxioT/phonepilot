import type { FrameMeta, RigStatus } from "@esp-auto/contracts";
import { Link, useParams } from "react-router";
import { usePutRigStatus, useRigs, useSnapshot } from "../api";
import { ErrorNote } from "../components/ErrorNote";
import { FrameWithMarker } from "../components/FrameWithMarker";
import { RigDock } from "../components/RigDock";
import { RigPhones } from "../components/RigPhones";
import { Card } from "../components/Card";
import { Lamp } from "../components/Lamp";
import { SecondaryButton } from "../components/SecondaryButton";
import { StatusList } from "../components/StatusRow";
import { StatusRows } from "../components/StatusBadge";
import { activePlatform, formatAgo } from "../format";
import { useRigSocket, useRigSocketEffects } from "../ws";
import { NewRunForm } from "./NewRun";
import { RigRuns } from "./RigRuns";

const MODE_LABEL = { touch: "Touch", abs_mouse: "Absolute mouse", rel_mouse: "Relative mouse" } as const;

export function Rig() {
  const rigId = useParams().rigId!;
  const rigs = useRigs();
  const rig = rigs.data?.rigs.find((r) => r.id === rigId);
  const live = useRigSocket(rigId);
  const put = usePutRigStatus();
  useRigSocketEffects(rigId, { status: put });
  const status: RigStatus | undefined = live.status ?? rig?.status;

  if (rigs.error) return <ErrorNote error={rigs.error} action="Loading the rig" />;
  if (rigs.isPending) return <p className="muted">Loading…</p>;
  if (!rig || !status) return <p className="empty">No rig with id <code>{rigId}</code>. <Link to="/rigs">Back to phones</Link></p>;

  return (
    <section className="rig-page">
      <header className="page-head">
        <div>
          <p className="legend crumbs"><Link to="/rigs">Phones</Link> / {activePlatform(rig.platform, status) === "ios" ? "iOS" : "Android"}</p>
          <h1>{rig.name}</h1>
        </div>
        <Lamp state={live.connected ? "ok" : "off"} className="socket">{live.connected ? "Live" : "Reconnecting…"}</Lamp>
      </header>

      <div className="rig-layout">
        <ScreenPanel rigId={rigId} />
        <div className="stack">
          <Readouts status={status} />
          <RigPhones rigId={rigId} status={status} />
          <NewRunForm rigId={rigId} />
          <RigRuns rigId={rigId} status={status} />
        </div>
      </div>

      <RigDock rigId={rigId} status={status} />
    </section>
  );
}

function ScreenPanel({ rigId }: { rigId: string }) {
  const snap = useSnapshot(rigId);
  const frame: FrameMeta | undefined = snap.data?.frame;
  return (
    <Card className="screen-panel" aria-label="Phone screen">
      <div className="device">
        {frame ? (
          <FrameWithMarker frameKey={frame.frameKey} w={frame.w} h={frame.h} alt={`Phone screen at ${new Date(frame.ts).toLocaleTimeString()}`} />
        ) : (
          <div className="device-blank"><p>No snapshot yet</p></div>
        )}
      </div>
      <div className="screen-actions">
        <SecondaryButton onClick={() => snap.mutate()} disabled={snap.isPending}>
          {snap.isPending ? "Capturing…" : "Take snapshot"}
        </SecondaryButton>
        {frame ? <span className="mono muted">{frame.w}×{frame.h} · {frame.ocr.length} text boxes</span> : null}
      </div>
      <ErrorNote error={snap.error} action="Snapshot" />
    </Card>
  );
}

function Readouts({ status }: { status: RigStatus }) {
  const { bridge, phone } = status;
  return (
    <Card className="readouts" aria-label="Status" legend="Status">
      <StatusList><StatusRows status={status} /></StatusList>
      <dl className="readout-grid">
        <div><dt className="legend">Pointer mode</dt><dd>{bridge.mode ? MODE_LABEL[bridge.mode] : "—"}</dd></div>
        <div><dt className="legend">Firmware</dt><dd className="mono">{bridge.fw ?? "—"}</dd></div>
        <div><dt className="legend">Board seen</dt><dd>{bridge.lastSeen ? formatAgo(bridge.lastSeen) : "never"}</dd></div>
        <div><dt className="legend">Screen</dt><dd className="mono">{phone.screen ? `${phone.screen.w}×${phone.screen.h}` : "—"}</dd></div>
        <div><dt className="legend">Phone app</dt><dd className="mono">{phone.appVer ?? "—"}</dd></div>
        <div><dt className="legend">Phone seen</dt><dd>{phone.lastSeen ? formatAgo(phone.lastSeen) : "never"}</dd></div>
      </dl>
    </Card>
  );
}
