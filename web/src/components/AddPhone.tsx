import type { AddPhoneResponse, CreateRigResponse, Rig, RigStatus } from "@esp-auto/contracts";
import { useState } from "react";
import { useAddPhoneToBoard, useCreateRig, useRigs } from "../api";
import { boardEverConnected, rigLabel } from "../format";
import { useRigSocket } from "../ws";
import { Card } from "./Card";
import { Checklist } from "./Checklist";
import { CopyButton } from "./CopyButton";
import { ErrorNote } from "./ErrorNote";
import { PrimaryButton } from "./PrimaryButton";
import { QrPanel } from "./QrPanel";
import { SecondaryButton } from "./SecondaryButton";

const POLL_MS = 2_000;

type Board = Rig & { status: RigStatus };

/**
 * Add phone. With a board already set up (online, or seen before), the new phone joins that board
 * (POST /api/rigs/:rigId/phones): one board → at once, several → pick one. "This phone has its own board" (and, with no
 * board yet, Add phone itself) makes a new rig (POST /api/rigs). Either way a QR of the pairing link follows, for the
 * phone's camera. The tokens live only in the mutation result and are dropped on Done.
 */
export function AddPhone({ buttonClassName, onPairing }: {
  buttonClassName?: string;
  /** True while the pairing card is showing, so a parent can keep this mounted when the new rig appears in lists. */
  onPairing?: (pairing: boolean) => void;
}) {
  const rigs = useRigs();
  const create = useCreateRig();
  const toBoard = useAddPhoneToBoard();
  const [picking, setPicking] = useState(false);
  const boards: Board[] = (rigs.data?.rigs ?? []).filter((r) => boardEverConnected(r.status));
  const done = () => { create.reset(); toBoard.reset(); onPairing?.(false); };

  if (create.data) return <PairingCard tokens={create.data} onDone={done} />;
  if (toBoard.data) return <BoardPairingCard tokens={toBoard.data} board={rigs.data?.rigs.find((r) => r.id === toBoard.data.rigId)} onDone={done} />;

  const pending = create.isPending || toBoard.isPending;
  // Until the list is in, we can't tell whether a board exists: wait rather than make a stray rig.
  const ready = !!rigs.data || !!rigs.error;
  const ownBoard = () => { toBoard.reset(); setPicking(false); create.mutate({}, { onSuccess: () => onPairing?.(true) }); };
  const addTo = (rigId: string) => { create.reset(); toBoard.mutate({ rigId }, { onSuccess: () => { setPicking(false); onPairing?.(true); } }); };
  const add = () => {
    if (boards.length === 0) ownBoard();
    else if (boards.length === 1) addTo(boards[0]!.id);
    else setPicking(true);
  };

  return (
    <div className="add-phone">
      <div className="actions">
        <PrimaryButton className={buttonClassName} onClick={add} disabled={pending || !ready} aria-expanded={boards.length > 1 ? picking : undefined}>
          {pending ? "Making a pairing code…" : "Add phone"}
        </PrimaryButton>
        {boards.length ? (
          <SecondaryButton compact onClick={ownBoard} disabled={pending}>This phone has its own board</SecondaryButton>
        ) : null}
      </div>
      {picking && boards.length > 1 ? (
        <div className="board-pick" role="group" aria-label="Pick a board">
          <p className="legend">Which board?</p>
          <p>The new phone joins a board you already set up. You switch the board between its phones later.</p>
          <div className="actions">
            {boards.map((b) => (
              <SecondaryButton key={b.id} onClick={() => addTo(b.id)} disabled={pending}>{rigLabel(b.name, b.status)}</SecondaryButton>
            ))}
            <SecondaryButton compact onClick={() => setPicking(false)} disabled={pending}>Cancel</SecondaryButton>
          </div>
        </div>
      ) : null}
      <ErrorNote error={create.error ?? toBoard.error} action="Adding the phone" />
    </div>
  );
}

/** The QR for a phone joining an existing board; the lamp turns ok once that phone shows online on the board's rig. */
function BoardPairingCard({ tokens, board, onDone }: { tokens: AddPhoneResponse; board: Board | undefined; onDone: () => void }) {
  const live = useRigSocket(tokens.rigId);
  const listed = useRigs();
  const fromList = listed.data?.rigs.find((r) => r.id === tokens.rigId)?.status.phones?.find((p) => p.id === tokens.phoneId);
  const phone = live.status?.phones?.find((p) => p.id === tokens.phoneId) ?? fromList;
  const connected = !!(phone?.online || fromList?.online);
  // Poll until the phone shows up, in case the socket is slow to push it.
  useRigs({ pollMs: connected ? false : POLL_MS });
  const boardName = board ? rigLabel(board.name, board.status) : tokens.rigId;

  return (
    <Card className="pairing" role="region" aria-label="Add phone" legend={`New phone · board of ${boardName}`}
      title={connected ? "Phone connected" : "Scan with the new phone's camera"}>
      <QrPanel value={tokens.pairingLink} label="Pairing QR code" linkLabel="Pairing link"
        instruction={connected
          ? `${phone?.name ?? "The phone"} is paired to this board. Open the board and press Use this phone when you want the board to drive it.`
          : "Point the new phone's camera at the code and tap the link. PhoneBridge opens and pairs it to this board by itself."}
        lamp={connected ? { state: "ok", legend: "Phone connected" } : { state: "working", legend: "Phone", value: "Waiting for the scan" }} />
      <div className="actions">
        {connected ? <PrimaryButton to={`/rigs/${encodeURIComponent(tokens.rigId)}`}>Open this board</PrimaryButton> : null}
        <SecondaryButton onClick={onDone}>{connected ? "Done" : "Close"}</SecondaryButton>
      </div>
      <details className="disclosure">
        <summary>Show phone token</summary>
        <p className="small muted">For a phone set up by hand. Shown once: only its hash is stored.</p>
        <dl className="secrets">
          <Secret label="Phone token" value={tokens.phoneToken} />
          <Secret label="App link" value={tokens.phonePairingUri} />
        </dl>
      </details>
    </Card>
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
