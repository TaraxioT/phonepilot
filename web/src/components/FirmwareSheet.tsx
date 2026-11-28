// Install or update firmware: its own sheet, apart from setting the Keyboard up, and no phone needed. Pick the port,
// flash, done; then optionally carry on to Set up over USB on the same port. The progress view is shared with the
// setup flow's own update (AttachSheet's flashing stage).
import { useEffect, useRef, useState } from "react";
import type { FlashPhase } from "../flash";
import { usbFirmware } from "../flash";
import { FIRMWARE_WORDS, FirmwareInstall, type FirmwareState } from "../firmwareInstall";
import { usbSupported } from "../serial";
import { Sheet } from "./Sheet";
import { Button } from "./ui";

/** The install's progress: what it's doing, a bar with the percentage, and "keep it plugged in". */
export function FlashProgressView({ phase, pct }: { phase: FlashPhase; pct: number }) {
  return (
    <div className="usb-step usb-flash">
      <p role="status">{FIRMWARE_WORDS.phase[phase]}</p>
      <div className="flash-bar" role="progressbar" aria-label="Installing the firmware" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}>
        <span style={{ width: `${pct}%` }} />
      </div>
      <p className="muted"><span className="flash-pct">{pct}%</span> · {FIRMWARE_WORDS.keepPlugged}</p>
    </div>
  );
}

/** One FirmwareInstall per open sheet (StrictMode safe), closed with it. */
export function useFirmwareInstall() {
  const ref = useRef<FirmwareInstall | null>(null);
  const [state, setState] = useState<FirmwareState | null>(null);
  const flow = () => {
    if (!ref.current) {
      const f = new FirmwareInstall(usbFirmware());
      f.subscribe(() => setState(f.get()));
      ref.current = f;
    }
    return ref.current;
  };
  useEffect(() => {
    setState(flow().get());
    return () => {
      ref.current?.close();
      ref.current = null;
    };
  }, []);
  return { state: state ?? flow().get(), flow };
}

/**
 * The install itself. `onContinue`: offered once it's done ("Set up over USB", on the same port); without it, Done
 * closes.
 */
export function FirmwarePanel({ onContinue, onDone }: { onContinue?: () => void; onDone: () => void }) {
  const { state, flow } = useFirmwareInstall();
  const stage = state.stage;
  const latest = state.latest;
  const choose = (label: string) => (
    <Button kind="primary" disabled={!latest} onClick={() => void flow().start()}>{label}</Button>
  );
  return (
    <div className="usb-setup firmware-install">
      {stage.k === "idle" ? (
        <div className="usb-step">
          {latest === undefined ? <p className="muted" role="status">{FIRMWARE_WORDS.checking}</p> : null}
          {latest === null ? <p className="inline-error" role="alert">{FIRMWARE_WORDS.none}</p> : null}
          {latest ? <p>{FIRMWARE_WORDS.intro(latest)}</p> : null}
          <p className="muted">{FIRMWARE_WORDS.keeps}</p>
          {choose("Choose the Phonepilot Keyboard")}
        </div>
      ) : null}
      {stage.k === "choosing" ? <p className="muted" role="status">{FIRMWARE_WORDS.choosing}</p> : null}
      {stage.k === "installing" ? <FlashProgressView phase={stage.phase} pct={stage.pct} /> : null}
      {stage.k === "done" ? (
        <div className="usb-step">
          <p className="add-next" role="status">{FIRMWARE_WORDS.done(stage.version)}</p>
          <p className="muted">{FIRMWARE_WORDS.doneLine}</p>
          <div className="card-actions">
            {onContinue ? <Button kind="primary" onClick={onContinue}>Set up over USB</Button> : null}
            <Button kind={onContinue ? "secondary" : "primary"} onClick={onDone}>Done</Button>
          </div>
        </div>
      ) : null}
      {stage.k === "failed" ? (
        <div className="usb-step">
          <p className="inline-error" role="alert">{stage.message}</p>
          {choose("Try again")}
        </div>
      ) : null}
      {stage.k === "cancelled" ? (
        <div className="usb-step">
          <p className="muted" role="status">{FIRMWARE_WORDS.cancelled}</p>
          {choose("Choose the Phonepilot Keyboard")}
        </div>
      ) : null}
    </div>
  );
}

/** The sheet: from the Keyboard card on a phone's page, and from Settings. */
export function FirmwareSheet({ onClose, onContinue }: { onClose: () => void; onContinue?: () => void }) {
  return (
    <Sheet title="Install or update firmware" onClose={onClose}>
      {usbSupported() ? (
        <FirmwarePanel onDone={onClose} onContinue={onContinue} />
      ) : (
        <p className="muted" role="note">This browser can't reach a Phonepilot Keyboard over USB. Use Chrome or Edge on a computer.</p>
      )}
    </Sheet>
  );
}
