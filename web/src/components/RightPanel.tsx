// The right panel (system.md § Right panel): the live screen you can use, the Clicker card, Leave it at home and Details.
import type { PhoneSummary } from "@phonepilot/contracts";
import { ChevronDown, ChevronRight, X } from "lucide-react";
import { useEffect, useState } from "react";
import { useNavigate } from "react-router";
import { useDeletePhone, useDetach, useRenamePhone, useUseClicker } from "../api";
import { errorText } from "../errors";
import { useHubStatus } from "../live";
import { clockTime, finishOnPhone, platformName } from "../phones";
import { usbSupported } from "../serial";
import { forgetPhone } from "../prefs";
import { HomeCard } from "./HomeCard";
import { LoopCard } from "./Loop";
import { RemoteScreen } from "./RemoteScreen";
import { Sheet } from "./Sheet";
import { Button, Card, ClickerGlyph, StatusDot } from "./ui";

function ClickerCard({ phone, onAttach, onUsb, onFirmware }: { phone: PhoneSummary; onAttach: () => void; onUsb: () => void; onFirmware?: () => void }) {
  const use = useUseClicker(phone.id);
  const detach = useDetach(phone.id);
  const [confirm, setConfirm] = useState(false);
  const c = phone.clicker;
  const name = c.name ?? "Phonepilot Keyboard";
  const kind = phone.platform === "ios" ? "iPhones" : "Android phones";
  let glyph: "attached" | "elsewhere" | "none" = "none";
  let title = "No Phonepilot Keyboard";
  let line: { text: string; tone?: "warning" | "danger" | "working" } | null = null;
  let actions: "attach" | "detach" | "use+detach" | null = null;
  let attaching = false;
  switch (c.state) {
    case "none":
      line = { text: "The AI needs a Phonepilot Keyboard to tap and type on this phone." };
      actions = "attach";
      break;
    case "pending":
      glyph = "attached";
      title = name;
      attaching = true;
      line = { text: finishOnPhone(phone.platform), tone: "working" };
      break;
    case "here":
      glyph = "attached";
      title = name;
      if (!c.online) line = { text: "The Phonepilot Keyboard is offline. Check that it is plugged in and on Wi-Fi.", tone: "danger" };
      else if (!c.connected) line = { text: `Not connected. Open Phonepilot on ${phone.name}.`, tone: "warning" };
      else line = { text: "Ready" };
      actions = "detach";
      break;
    case "elsewhere":
      glyph = "elsewhere";
      title = name;
      line = { text: `${name} is on ${c.onPhone?.name ?? "another phone"}` };
      actions = "use+detach";
      break;
  }
  const update = c.updateTo
    ? c.state === "elsewhere"
      ? `Update the Phonepilot Keyboard to ${c.updateTo} to switch between two ${kind}.`
      : `Update the Phonepilot Keyboard to ${c.updateTo} to attach it from inside Phonepilot. Until then, attach it in the iPhone's Settings → Bluetooth.`
    : null;
  const error = use.error ?? detach.error;
  // The other way forward: the Clicker plugged into this computer (pending attach, or attached but offline).
  const usb = usbSupported() && (c.state === "pending" || (c.state === "here" && !c.online));

  return (
    <Card label="Phonepilot Keyboard" className="clicker-card">
      <div className="clicker-head">
        <ClickerGlyph state={glyph} size={24} />
        <div>
          <p className="clicker-name">{title}</p>
          {line ? (
            <p className="clicker-line" data-tone={line.tone}>
              {attaching ? <StatusDot state="attaching" /> : null}
              {line.text}
            </p>
          ) : null}
        </div>
      </div>
      {update ? <p className="clicker-update">{update}</p> : null}
      {error ? <p className="inline-error" role="alert">{errorText(error)}</p> : null}
      <div className="card-actions">
        {actions === "attach" ? <Button kind="primary" size="sm" onClick={onAttach}>Attach Phonepilot Keyboard</Button> : null}
        {actions === "attach" && onFirmware && usbSupported() ? <Button kind="secondary" size="sm" onClick={onFirmware}>Install or update firmware</Button> : null}
        {usb ? <Button kind={c.state === "pending" ? "secondary" : "primary"} size="sm" onClick={onUsb}>Set up over USB</Button> : null}
        {actions === "use+detach" && !(update && c.state === "elsewhere") ? (
          <Button kind="primary" size="sm" busy={use.isPending} onClick={() => use.mutate()}>{use.isPending ? "Switching to this phone…" : "Use it here"}</Button>
        ) : null}
        {actions === "detach" || actions === "use+detach" ? (
          <Button kind="secondary" size="sm" onClick={() => setConfirm(true)}>Detach</Button>
        ) : null}
      </div>
      {confirm ? (
        <Sheet title="Detach the Phonepilot Keyboard?" onClose={() => setConfirm(false)} footer={
          <>
            <Button kind="secondary" onClick={() => setConfirm(false)}>Cancel</Button>
            <Button kind="danger" busy={detach.isPending} onClick={() => detach.mutate(undefined, { onSettled: () => setConfirm(false) })}>Detach</Button>
          </>
        }>
          <p>The AI can't tap on this phone until you attach a Phonepilot Keyboard again. The Keyboard stays paired, so that's quick.</p>
        </Sheet>
      ) : null}
    </Card>
  );
}

function Details({ phone }: { phone: PhoneSummary }) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState(phone.name);
  const [confirm, setConfirm] = useState(false);
  const rename = useRenamePhone(phone.id);
  const remove = useDeletePhone();
  const navigate = useNavigate();
  const hub = useHubStatus(phone.id);
  useEffect(() => setName(phone.name), [phone.name]);
  const active = hub?.phones?.find((p) => p.id === phone.id)?.active;
  const appVer = active ? hub?.phone.appVer : undefined;
  const trimmed = name.trim();

  return (
    <section className="details">
      <button type="button" className="details-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
        {open ? <ChevronDown size={18} aria-hidden /> : <ChevronRight size={18} aria-hidden />} Details
      </button>
      {open ? (
        <div className="details-body">
          <dl className="facts">
            <dt>Kind</dt><dd>{platformName(phone)}</dd>
            {appVer ? <><dt>Phonepilot</dt><dd>{appVer}</dd></> : null}
            {phone.clicker.fw ? <><dt>Phonepilot Keyboard version</dt><dd>{phone.clicker.fw}</dd></> : null}
            <dt>Last seen</dt><dd>{phone.online ? "Now" : phone.lastSeen ? clockTime(phone.lastSeen) : "Not yet"}</dd>
          </dl>
          <form className="rename" onSubmit={(e) => {
            e.preventDefault();
            if (trimmed && trimmed !== phone.name) rename.mutate(trimmed);
          }}>
            <label className="field">
              <span className="label">Name</span>
              <input value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />
            </label>
            <Button kind="secondary" size="sm" type="submit" disabled={!trimmed || trimmed === phone.name} busy={rename.isPending}>Rename</Button>
          </form>
          {rename.error ? <p className="inline-error" role="alert">{errorText(rename.error)}</p> : null}
          <Button kind="ghost" size="sm" className="danger-ghost" onClick={() => setConfirm(true)}>Remove phone</Button>
        </div>
      ) : null}
      {confirm ? (
        <Sheet title={`Remove ${phone.name}?`} onClose={() => setConfirm(false)} footer={
          <>
            <Button kind="secondary" onClick={() => setConfirm(false)}>Cancel</Button>
            <Button kind="danger" busy={remove.isPending} onClick={() => remove.mutate(phone.id, {
              onSuccess: () => {
                forgetPhone(phone.id);
                setConfirm(false);
                navigate("/", { replace: true });
              },
            })}>Remove phone</Button>
          </>
        }>
          <p>{phone.name} stops working with Phonepilot. Its tasks stay in History. To use it again, add it again.</p>
          {remove.error ? <p className="inline-error" role="alert">{errorText(remove.error)}</p> : null}
        </Sheet>
      ) : null}
    </section>
  );
}

export function RightPanel({ phone, onAttach, onUsb, onFirmware, onClose }: {
  phone: PhoneSummary; onAttach: () => void; onUsb: () => void; onFirmware?: () => void; onClose: () => void;
}) {
  const navigate = useNavigate();
  return (
    <aside className="right-panel" aria-label="Phone panel">
      <header className="panel-head">
        <span className="panel-title">{phone.name}</span>
        <Button kind="icon" size="sm" aria-label="Close the panel" onClick={onClose} icon={<X size={18} />} />
      </header>
      <div className="panel-body">
        <LoopCard phone={phone} />
        <RemoteScreen phone={phone} onExpand={() => navigate(`/phones/${encodeURIComponent(phone.id)}/screen`)} />
        <ClickerCard phone={phone} onAttach={onAttach} onUsb={onUsb} onFirmware={onFirmware} />
        {phone.clicker.state !== "none" ? <HomeCard phone={phone} /> : null}
        <Details phone={phone} />
      </div>
    </aside>
  );
}
