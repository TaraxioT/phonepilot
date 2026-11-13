import type { CreateRigResponse, RigStatus } from "@esp-auto/contracts";
import { useCreateRig, useRigs } from "../api";
import { useRigSocket } from "../ws";
import { Card } from "./Card";
import { Checklist } from "./Checklist";
import { CopyButton } from "./CopyButton";
import { ErrorNote } from "./ErrorNote";
import { PrimaryButton } from "./PrimaryButton";
import { QrPanel } from "./QrPanel";
import { SecondaryButton } from "./SecondaryButton";

const POLL_MS = 2_000;

/**
 * One-click Add phone: POST /api/rigs with no form, then a QR of the pairing link for the phone's camera. The lamp
 * follows the new rig (its socket, plus a poll as a fallback) and turns ok the moment the phone connects.
 * The tokens live only in the mutation result and are dropped on Done.
 */
export function AddPhone({ buttonClassName, onPairing }: {
  buttonClassName?: string;
  /** True while the pairing card is showing, so a parent can keep this mounted when the new rig appears in lists. */
  onPairing?: (pairing: boolean) => void;
}) {
  const create = useCreateRig();
  if (create.data) return <PairingCard tokens={create.data} onDone={() => { create.reset(); onPairing?.(false); }} />;
  return (
    <div className="add-phone">
      <PrimaryButton className={buttonClassName} onClick={() => create.mutate({}, { onSuccess: () => onPairing?.(true) })} disabled={create.isPending}>
        {create.isPending ? "Making a pairing code…" : "Add phone"}
      </PrimaryButton>
      <ErrorNote error={create.error} action="Adding the phone" />
    </div>
  );
}

function PairingCard({ tokens, onDone }: { tokens: CreateRigResponse; onDone: () => void }) {
  const live = useRigSocket(tokens.rigId);
  const listed = useRigs();
  const fromList: RigStatus | undefined = listed.data?.rigs.find((r) => r.id === tokens.rigId)?.status;
  const status = live.status ?? fromList;
  const connected = !!status?.phone.online;
  // Poll until the phone shows up, in case the socket is slow to (re)connect.
  useRigs({ pollMs: connected ? false : POLL_MS });

  return (
    <Card className="pairing" role="region" aria-label="Add phone" legend={`New phone · ${tokens.rigId}`}
      title={connected ? "Phone connected" : "Scan with your phone's camera"}>
      <QrPanel value={tokens.pairingLink} label="Pairing QR code" linkLabel="Pairing link"
        instruction={connected ? (status?.bridge.online ? "Ready. Give it tasks from the Task page." : "PhoneBridge is finishing the setup on the phone.") : "Point the camera at the code and tap the link. PhoneBridge opens and pairs by itself."}
        lamp={connected ? { state: "ok", legend: "Phone connected" } : { state: "working", legend: "Phone", value: "Waiting for the scan" }} />
      {connected ? (
        <Checklist label="Setup" items={[
          { id: "phone", label: "Phone", state: "ok", value: "Connected" },
          { id: "board", label: "Board", state: status?.bridge.online ? "ok" : "working",
            value: status?.bridge.online ? "Online" : "Setting up", hint: "PhoneBridge pairs the board over Bluetooth and puts it on Wi-Fi." },
        ]} />
      ) : null}
      <div className="actions">
        {connected ? <PrimaryButton to={`/rigs/${encodeURIComponent(tokens.rigId)}`}>Open this phone</PrimaryButton> : null}
        <SecondaryButton onClick={onDone}>{connected ? "Done" : "Close"}</SecondaryButton>
      </div>
      <details className="disclosure">
        <summary>Show board/bridge token</summary>
        <p className="small muted">For a board or phone set up by hand. Shown once: only their hashes are stored.</p>
        <dl className="secrets">
          <Secret label="Bridge token" value={tokens.bridgeToken} hint="Enter it on the board's setup page." />
          <Secret label="Phone token" value={tokens.phoneToken} />
          <Secret label="App link" value={tokens.phonePairingUri} />
        </dl>
      </details>
    </Card>
  );
}

function Secret({ label, value, hint }: { label: string; value: string; hint?: string }) {
  const id = `secret-${label.replaceAll(" ", "-").toLowerCase()}`;
  return (
    <div className="secret">
      <dt id={id} className="legend">{label}</dt>
      <dd>
        <code aria-labelledby={id} className="secret-value">{value}</code>
        <CopyButton value={value} label={`Copy ${label.toLowerCase()}`} />
        {hint ? <span className="small muted secret-hint">{hint}</span> : null}
      </dd>
    </div>
  );
}
