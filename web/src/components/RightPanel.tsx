// The right panel (system.md § Right panel): the live screen, the Clicker card and Details.
import type { PhoneSummary } from "@esp-auto/contracts";
import { ChevronDown, ChevronRight, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { api, errorCode, useDeletePhone, useDetach, useRenamePhone, useUseClicker } from "../api";
import { errorText } from "../errors";
import { setLatestFrame, useHubStatus, useLatestFrame } from "../live";
import { clockTime, platformName } from "../phones";
import { forgetPhone } from "../prefs";
import type { Shot } from "../timeline";
import { ScreenFrame, screenAspect } from "./Screen";
import { Sheet } from "./Sheet";
import { Button, Card, ClickerGlyph, StatusDot } from "./ui";

const LIVE_REFRESH_MS = 3_000;

function usePageVisible() {
  const [visible, setVisible] = useState(() => typeof document === "undefined" || document.visibilityState === "visible");
  useEffect(() => {
    const on = () => setVisible(document.visibilityState === "visible");
    document.addEventListener("visibilitychange", on);
    return () => document.removeEventListener("visibilitychange", on);
  }, []);
  return visible;
}

/** The phone's screen, refreshed while the panel is open and the window is visible. */
function LiveScreen({ phone, activeShot }: { phone: PhoneSummary; activeShot: Shot | null }) {
  const frame = useLatestFrame(phone.id);
  const visible = usePageVisible();
  const [noScreen, setNoScreen] = useState(false);
  const [flash, setFlash] = useState(0);
  const polling = visible && phone.online;

  useEffect(() => {
    if (!polling) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const tick = async () => {
      try {
        const { frame: f } = await api.snapshot(phone.id);
        if (stopped) return;
        setNoScreen(false);
        setLatestFrame(phone.id, { frameKey: f.frameKey, w: f.w, h: f.h, ts: f.ts });
      } catch (e) {
        if (!stopped && errorCode(e) === "phone_offline") setNoScreen(true);
      }
      if (!stopped) timer = setTimeout(() => void tick(), LIVE_REFRESH_MS);
    };
    void tick();
    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
    };
  }, [polling, phone.id]);

  const key = frame?.frameKey ?? null;
  const prev = useRef(key);
  useEffect(() => {
    if (key && key !== prev.current) setFlash((n) => n + 1);
    prev.current = key;
  }, [key]);

  const status = !phone.online
    ? { dot: "offline" as const, text: phone.lastSeen ? `Offline · seen ${clockTime(phone.lastSeen)}` : "Offline" }
    : !visible ? { dot: "offline" as const, text: "Paused" } : { dot: "working" as const, text: "Live" };
  const markers = activeShot && frame && activeShot.frameKey === frame.frameKey ? activeShot.markers : [];
  const w = frame?.w ?? (phone.platform === "ios" ? 1206 : 1260);
  const h = frame?.h ?? (phone.platform === "ios" ? 2622 : 2800);

  return (
    <Card label="Live screen" className="live-card" action={
      <span className="live-status"><StatusDot state={status.dot} key={flash} className={flash ? "flash-once" : undefined} />{status.text}</span>
    }>
      <div className="live-frame-wrap">
        {noScreen && !frame ? (
          <div className="screen no-screen" style={screenAspect(w, h)}>
            <p>{phone.platform === "ios" ? `Show screen to the AI on the ${phone.name}.` : `Let the AI see the screen on the ${phone.name}.`}</p>
          </div>
        ) : (
          <ScreenFrame frameKey={frame?.frameKey ?? null} w={w} h={h} markers={markers} fresh alt={`${phone.name}'s screen`}
            className={["live-frame", phone.online ? "" : "dim"].join(" ")} />
        )}
      </div>
    </Card>
  );
}

function ClickerCard({ phone, onAttach }: { phone: PhoneSummary; onAttach: () => void }) {
  const use = useUseClicker(phone.id);
  const detach = useDetach(phone.id);
  const [confirm, setConfirm] = useState(false);
  const c = phone.clicker;
  const name = c.name ?? "Clicker";
  const kind = phone.platform === "ios" ? "iPhones" : "Android phones";
  let glyph: "attached" | "elsewhere" | "none" = "none";
  let title = "No Clicker";
  let line: { text: string; tone?: "warning" | "danger" | "working" } | null = null;
  let actions: "attach" | "detach" | "use+detach" | null = null;
  let attaching = false;
  switch (c.state) {
    case "none":
      line = { text: "The AI needs a Clicker to tap and type on this phone." };
      actions = "attach";
      break;
    case "pending":
      glyph = "attached";
      title = name;
      attaching = true;
      line = { text: phone.platform === "ios"
        ? "Finish on the iPhone: Settings → Bluetooth, then tap the Clicker."
        : "Finish on the phone: tap Pair.", tone: "working" };
      break;
    case "here":
      glyph = "attached";
      title = name;
      if (!c.online) line = { text: "The Clicker is offline. Check that it is plugged in and on Wi-Fi.", tone: "danger" };
      else if (!c.connected) line = { text: `Not connected. Open PhoneBridge on ${phone.name}.`, tone: "warning" };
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
      ? `Update the Clicker to ${c.updateTo} to switch between two ${kind}.`
      : `Update the Clicker to ${c.updateTo} to attach it from inside PhoneBridge. Until then, attach it in the iPhone's Settings → Bluetooth.`
    : null;
  const error = use.error ?? detach.error;

  return (
    <Card label="Clicker" className="clicker-card">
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
        {actions === "attach" ? <Button kind="primary" size="sm" onClick={onAttach}>Attach Clicker</Button> : null}
        {actions === "use+detach" && !(update && c.state === "elsewhere") ? (
          <Button kind="primary" size="sm" busy={use.isPending} onClick={() => use.mutate()}>Use it here</Button>
        ) : null}
        {actions === "detach" || actions === "use+detach" ? (
          <Button kind="secondary" size="sm" onClick={() => setConfirm(true)}>Detach</Button>
        ) : null}
      </div>
      {confirm ? (
        <Sheet title={`Detach ${name} from ${phone.name}?`} onClose={() => setConfirm(false)} footer={
          <>
            <Button kind="secondary" onClick={() => setConfirm(false)}>Cancel</Button>
            <Button kind="danger" busy={detach.isPending} onClick={() => detach.mutate(undefined, { onSettled: () => setConfirm(false) })}>Detach</Button>
          </>
        }>
          <p>The AI can't work on {phone.name} until a Clicker is attached again.</p>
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
            {appVer ? <><dt>PhoneBridge</dt><dd>{appVer}</dd></> : null}
            {phone.clicker.fw ? <><dt>Clicker version</dt><dd>{phone.clicker.fw}</dd></> : null}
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
          <p>{phone.name} stops working with esp-auto. Its tasks stay in History. To use it again, add it again.</p>
          {remove.error ? <p className="inline-error" role="alert">{errorText(remove.error)}</p> : null}
        </Sheet>
      ) : null}
    </section>
  );
}

export function RightPanel({ phone, activeShot, onAttach, onClose }: { phone: PhoneSummary; activeShot: Shot | null; onAttach: () => void; onClose: () => void }) {
  return (
    <aside className="right-panel" aria-label="Phone panel">
      <header className="panel-head">
        <span className="panel-title">{phone.name}</span>
        <Button kind="icon" size="sm" aria-label="Close the panel" onClick={onClose} icon={<X size={18} />} />
      </header>
      <div className="panel-body">
        <LiveScreen phone={phone} activeShot={activeShot} />
        <ClickerCard phone={phone} onAttach={onAttach} />
        <Details phone={phone} />
      </div>
    </aside>
  );
}
