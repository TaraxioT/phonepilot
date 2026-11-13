import type { ReactNode } from "react";
import { CopyButton } from "./CopyButton";
import { Lamp, type LampState } from "./Lamp";
import { QrCode } from "./QrCode";

/**
 * Console QrPanel: a white tile (the QR needs a light quiet zone) on surface, the link under it in mono with a copy
 * button, and a lamp that turns ok the moment the phone connects.
 */
export function QrPanel({ value, label, instruction, lamp, linkLabel }: {
  value: string;
  /** Accessible name of the QR image. */
  label: string;
  instruction?: ReactNode;
  lamp?: { state: LampState; legend: string; value?: string };
  /** Accessible name of the link text. */
  linkLabel?: string;
}) {
  return (
    <div className="qr-panel">
      <QrCode value={value} label={label} />
      <div className="qr-side">
        {instruction ? <p className="qr-instruction">{instruction}</p> : null}
        {lamp ? (
          <Lamp state={lamp.state} value={lamp.value} role="status" label="Phone connection" className="qr-lamp">{lamp.legend}</Lamp>
        ) : null}
        <div className="qr-link">
          <code className="qr-link-text" aria-label={linkLabel}>{value}</code>
          <CopyButton value={value} label="Copy link" />
        </div>
      </div>
    </div>
  );
}
