import type { Platform, RigStatus } from "@esp-auto/contracts";
import { useState } from "react";
import { useAddPhone, useRemovePhone, useRigs, useSetActivePhone } from "../api";
import { formatAgo, type RigPhone } from "../format";
import { Card } from "./Card";
import { ErrorNote } from "./ErrorNote";
import { Lamp } from "./Lamp";
import { QrPanel } from "./QrPanel";
import { SecondaryButton } from "./SecondaryButton";

const POLL_MS = 2_000;
const PLATFORM_LABEL: Record<Platform, string> = { android: "Android", ios: "iPhone" };
/** What the board becomes for each platform after a switch. */
const BOARD_AS: Record<Platform, string> = { android: "touch screen", ios: "mouse" };

/** The one-off step on the phone after the board switches to it. */
function nextStep(p: RigPhone): string {
  return p.platform === "ios"
    ? "On the iPhone: Settings → Bluetooth → pair the board (name ends in -A), then turn on AssistiveTouch. You only do this once."
    : `The ${p.name} reconnects to the board by itself.`;
}

/**
 * One board, several phones: every phone paired to this rig's board, which one the board drives now, a two-step
 * switch (refused during a run), "Remove" for an inactive phone (asks first; never the active one), and "Add another
 * phone" with its own pairing QR.
 */
export function RigPhones({ rigId, status }: { rigId: string; status: RigStatus }) {
  const switcher = useSetActivePhone(rigId);
  const remover = useRemovePhone(rigId);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  const [switched, setSwitched] = useState<RigPhone | null>(null);
  // The switch's own reply wins until a newer status (socket or list) replaces the one it was made against.
  const [reply, setReply] = useState<{ base: RigStatus; result: RigStatus } | null>(null);
  const view = reply && reply.base === status ? reply.result : status;

  const phones = view.phones ?? [];
  const active = phones.find((p) => p.active);
  const busy = !!view.activeRunId;
  const target = phones.find((p) => p.id === confirming && !p.active);
  const doomed = phones.find((p) => p.id === removing && !p.active);

  const ask = (p: RigPhone) => {
    switcher.reset();
    remover.reset();
    setSwitched(null);
    setRemoving(null);
    setConfirming(p.id);
  };
  const askRemove = (p: RigPhone) => {
    switcher.reset();
    remover.reset();
    setConfirming(null);
    setRemoving(p.id);
  };
  const remove = () => {
    if (!doomed) return;
    remover.mutate(doomed.id, { onSuccess: () => setRemoving(null) });
  };
  const confirm = () => {
    if (!target) return;
    const base = status;
    switcher.mutate(target.id, {
      onSuccess: (result) => {
        setReply({ base, result });
        setConfirming(null);
        setSwitched(target);
      },
    });
  };

  return (
    <Card className="rig-phones" aria-label="Phones on this board" legend={`${phones.length} paired`} title="Phones on this board">
      {phones.length ? (
        <ul className="status-list" aria-label="Phones">
          {phones.map((p) => (
            <li key={p.id} className="status-row phone-row" data-state={p.online ? "ok" : "off"} data-active={p.active} aria-label={p.name}>
              <Lamp state={p.online ? "ok" : "off"} className="phone-name" title={p.online ? "Online" : "Offline"}>{p.name}</Lamp>
              <span className="status-value">{PLATFORM_LABEL[p.platform]}</span>
              <span className="status-action">
                {p.active ? <span className="active-tag">Active</span> : (
                  <span className="phone-actions">
                    <SecondaryButton compact onClick={() => ask(p)} disabled={busy || switcher.isPending} aria-pressed={confirming === p.id}>
                      Use this phone
                    </SecondaryButton>
                    <SecondaryButton compact onClick={() => askRemove(p)} disabled={remover.isPending} aria-pressed={removing === p.id}>
                      Remove
                    </SecondaryButton>
                  </span>
                )}
              </span>
              {!p.online ? (
                <span className="status-hint">{p.lastSeen ? `Offline · seen ${formatAgo(p.lastSeen)}` : "Not connected yet"}</span>
              ) : null}
            </li>
          ))}
        </ul>
      ) : (
        <p className="muted">This board's phones aren't listed yet.</p>
      )}

      {busy && phones.length > 1 ? (
        <p className="note" data-tone="warn">A task is running. Switch phones when it finishes, or stop it.</p>
      ) : null}

      {target ? (
        <div className="phone-confirm" role="group" aria-label="Switch phones">
          <p>
            The board restarts as a {BOARD_AS[target.platform]} for {target.name}.
            {active ? ` ${active.name} loses it until you switch back.` : ""}
          </p>
          <div className="actions">
            <SecondaryButton onClick={confirm} disabled={busy || switcher.isPending}>
              {switcher.isPending ? "Switching…" : `Switch to ${target.name}`}
            </SecondaryButton>
            <SecondaryButton onClick={() => { setConfirming(null); switcher.reset(); }} disabled={switcher.isPending}>Cancel</SecondaryButton>
          </div>
        </div>
      ) : null}
      <ErrorNote error={switcher.error} action="Switching phones" />

      {doomed ? (
        <div className="phone-confirm" role="group" aria-label="Remove phone">
          <p>
            {doomed.name} is unpaired from this board and PhoneBridge on it stops working with the board. To use it again,
            add it with a new code.
          </p>
          <div className="actions">
            <SecondaryButton onClick={remove} disabled={remover.isPending}>
              {remover.isPending ? "Removing…" : `Remove ${doomed.name}`}
            </SecondaryButton>
            <SecondaryButton onClick={() => { setRemoving(null); remover.reset(); }} disabled={remover.isPending}>Cancel</SecondaryButton>
          </div>
        </div>
      ) : null}
      <ErrorNote error={remover.error} action="Removing the phone" />

      {switched ? (
        <div className="phone-next" role="status" aria-label="Next step">
          <p className="legend">Next step · {switched.name}</p>
          <p>{nextStep(switched)}</p>
          <SecondaryButton compact onClick={() => setSwitched(null)}>Got it</SecondaryButton>
        </div>
      ) : null}

      <AddBoardPhone rigId={rigId} status={view} />
    </Card>
  );
}

/** POST /api/rigs/:rigId/phones, then a QR of the pairing link; the lamp turns ok once that phone shows online. */
function AddBoardPhone({ rigId, status }: { rigId: string; status: RigStatus }) {
  const add = useAddPhone(rigId);
  const tokens = add.data;
  const listed = useRigs();
  const fromList = listed.data?.rigs.find((r) => r.id === rigId)?.status.phones?.find((p) => p.id === tokens?.phoneId);
  const phone = status.phones?.find((p) => p.id === tokens?.phoneId) ?? fromList;
  const connected = !!(phone?.online || fromList?.online);
  // Poll until the phone shows up, in case the socket is slow to push it.
  useRigs({ pollMs: tokens && !connected ? POLL_MS : false });

  if (!tokens) {
    return (
      <div className="add-board-phone">
        <SecondaryButton onClick={() => add.mutate({})} disabled={add.isPending}>
          {add.isPending ? "Making a pairing code…" : "Add another phone to this board"}
        </SecondaryButton>
        <ErrorNote error={add.error} action="Adding the phone" />
      </div>
    );
  }
  return (
    <div className="board-pairing" role="region" aria-label="Add another phone">
      <p className="legend">New phone · {phone?.name ?? tokens.phoneId}</p>
      <QrPanel value={tokens.pairingLink} label="Pairing QR code" linkLabel="Pairing link"
        instruction={connected
          ? "Paired to this board. Press Use this phone above when you want the board to drive it."
          : "Scan with the new phone's camera and tap the link. PhoneBridge opens and pairs by itself."}
        lamp={connected ? { state: "ok", legend: "Phone connected" } : { state: "working", legend: "Phone", value: "Waiting for the scan" }} />
      <div className="actions">
        <SecondaryButton onClick={() => add.reset()}>{connected ? "Done" : "Close"}</SecondaryButton>
      </div>
    </div>
  );
}
