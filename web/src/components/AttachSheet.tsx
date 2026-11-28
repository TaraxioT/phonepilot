// Attach Clicker from the computer (decisions §4.3): pick one of the account's Clickers; the phone then shows one
// prompt to finish the Bluetooth link, and the card says "Finish on the phone" until it has.
// "Either side" (2026-11-25): or set the Clicker up here over USB (Web Serial), a brand-new one included. The computer
// does Wi-Fi and online; the Bluetooth step is always one tap on the phone. Progress from either side shows in one list.
import type { ClickerSummary, PhoneSummary, SetupProgress, SetupStep, WifiNetwork } from "@phonepilot/contracts";
import { useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { api, keys, useAttach, useClickers, usePhones } from "../api";
import { errorText } from "../errors";
import { usbFirmware } from "../flash";
import { finishOnPhone } from "../phones";
import { openClickerLink, usbOpenerTiming, usbSupported } from "../serial";
import { canJoin, PAIRING_MS, type UsbSetup as UsbSetupFlow, UsbSetup, type UsbStage, type UsbState, WORDS } from "../usbSetup";
import { FirmwarePanel, FlashProgressView } from "./FirmwareSheet";
import { SetupSteps } from "./SetupSteps";
import { Sheet } from "./Sheet";
import { Button, ClickerGlyph, type StampState } from "./ui";

export function clickerPickLine(c: ClickerSummary, phones: PhoneSummary[]): string {
  if (!c.online) return "Offline";
  if (c.activePhoneId) return `On ${phones.find((p) => p.id === c.activePhoneId)?.name ?? "another phone"}`;
  return "Not attached";
}

/** The Clicker's steps over USB: the two this computer does, then the three only the phone can do. */
export const USB_STEPS: SetupStep[] = ["clicker_wifi", "clicker_online", "clicker_connected", "test_tap", "ready"];
const PHONE_ONLY = new Set<SetupStep>(["clicker_connected", "test_tap", "ready"]);

/** Whether the phone is done: its Clicker serves it and is connected over Bluetooth. */
export const phoneReady = (p: PhoneSummary, clickerId: string | null) =>
  p.clicker.state === "here" && p.clicker.connected && (!clickerId || p.clicker.id === clickerId);

/**
 * One checklist from both sides: for Wi-Fi and online, the newer of the phone's report and this computer's; the
 * Bluetooth steps come from the phone, and "connected" / "Ready" from the live phone itself.
 */
export function usbChecklist(phone: PhoneSummary, local: UsbState["local"], clickerId: string | null): SetupProgress {
  const out: SetupProgress = {};
  for (const s of ["clicker_wifi", "clicker_online"] as const) {
    const mine = local[s];
    const theirs = phone.setup[s];
    const rec = mine && (!theirs || mine.at >= theirs.at) ? mine : theirs;
    if (rec) out[s] = rec;
  }
  const ready = phoneReady(phone, clickerId);
  const connected = phone.setup.clicker_connected;
  if (ready) {
    out.clicker_connected = { state: "done", at: connected?.at ?? Date.now() };
    out.test_tap = phone.setup.test_tap?.state === "done" ? phone.setup.test_tap : { state: "skipped", at: Date.now() };
    out.ready = { state: "done", at: phone.setup.ready?.at ?? Date.now() };
  } else if (connected && connected.state !== "done") {
    out.clicker_connected = connected;
  }
  return out;
}

/**
 * `usb`: open straight into setting the Keyboard up over USB. `reuse`: and connect at once on the port the firmware
 * installer just used (Install or update firmware → Set up over USB).
 */
export function AttachSheet({ phone, usb: startUsb, reuse, onClose }: { phone: PhoneSummary; usb?: boolean; reuse?: boolean; onClose: () => void }) {
  const clickers = useClickers();
  const phones = usePhones();
  const attach = useAttach(phone.id);
  const list = clickers.data?.clickers ?? [];
  const [mode, setMode] = useState<"pick" | "usb" | "firmware">(startUsb || reuse ? "usb" : "pick");
  const usb = useUsbSetup(phone);
  const canUsb = usbSupported();
  const ready = !!usb.state && usb.state.stage.k === "phone" && phoneReady(phone, usb.state.clickerId);

  const startUsbNow = () => {
    setMode("usb");
    void usb.flow().start();
  };
  const continueOnPort = () => {
    setMode("usb");
    void usb.flow().start({ reuse: true });
  };
  useEffect(() => {
    if (reuse && usbSupported()) void usb.flow().start({ reuse: true });
    // only when the sheet opens
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const noSerial = (
    <p className="muted" role="note">
      This browser can't reach a Phonepilot Keyboard over USB. Use Chrome or Edge on a computer, or finish on the phone: open Phonepilot on {phone.name} and tap Attach Phonepilot Keyboard.
    </p>
  );

  if (mode === "firmware") {
    return (
      <Sheet title="Install or update firmware" onClose={onClose}>
        <FirmwarePanel onContinue={continueOnPort} onDone={() => setMode("usb")} />
      </Sheet>
    );
  }

  if (mode === "usb") {
    return (
      <Sheet title="Attach Phonepilot Keyboard" onClose={onClose} footer={ready ? <Button kind="primary" onClick={onClose}>Done</Button> : undefined}>
        <p className="sheet-lede">
          This computer puts the Phonepilot Keyboard on Wi-Fi and gets it online. The last step is one tap on {phone.name}, where Bluetooth asks to connect.
        </p>
        {canUsb ? <UsbPanel phone={phone} state={usb.state} flow={usb.flow} ready={ready} onFirmware={() => setMode("firmware")} /> : noSerial}
      </Sheet>
    );
  }

  return (
    <Sheet title="Attach Phonepilot Keyboard" onClose={onClose}>
      <p className="sheet-lede">Pick the Phonepilot Keyboard for {phone.name}. Then finish on the phone: it asks once to pair over Bluetooth.</p>
      {attach.error ? <p className="inline-error" role="alert">{errorText(attach.error)}</p> : null}
      {clickers.error ? <p className="inline-error" role="alert">{errorText(clickers.error)}</p> : null}
      {clickers.isPending ? <p className="muted">Looking for your Phonepilot Keyboards…</p> : null}
      {clickers.data && list.length === 0 ? (
        <div className="empty-note">
          <ClickerGlyph state="base" size={48} />
          <p><strong>No Phonepilot Keyboard in your account yet.</strong></p>
          {canUsb ? (
            <>
              <p className="muted">Plug the Phonepilot Keyboard into this computer with a USB cable and set it up here.</p>
              <Button kind="primary" onClick={startUsbNow}>Set up over USB</Button>
              <Button kind="ghost" onClick={() => setMode("firmware")}>New or blank Keyboard? Install the firmware first</Button>
              <p className="muted">Or open Phonepilot on {phone.name} and tap Attach Phonepilot Keyboard. It sets the new Keyboard up over Bluetooth.</p>
            </>
          ) : (
            <>
              <p className="muted">Plug in the Phonepilot Keyboard, open Phonepilot on {phone.name} and tap Attach Phonepilot Keyboard. It sets the new Keyboard up over Bluetooth.</p>
              {noSerial}
            </>
          )}
        </div>
      ) : null}
      {list.length ? (
        <ul className="pick-list" aria-label="Your Phonepilot Keyboards">
          {list.map((c) => {
            const mine = phone.clicker.id === c.id;
            return (
              <li key={c.id}>
                <button type="button" className="pick-row" disabled={mine || attach.isPending} aria-busy={attach.isPending && attach.variables === c.id}
                  onClick={() => attach.mutate(c.id, { onSuccess: onClose })}>
                  <ClickerGlyph state={c.activePhoneId ? (c.activePhoneId === phone.id ? "attached" : "elsewhere") : "base"} size={24} />
                  <span className="pick-text">
                    <span className="pick-name">{c.name}</span>
                    <span className="pick-line">{mine ? `Attached to ${phone.name}` : clickerPickLine(c, phones.data?.phones ?? [])}</span>
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      ) : null}
      {list.length ? (
        <div className="usb-offer">
          <p className="muted">A new Phonepilot Keyboard, or one that's offline? Plug it into this computer and set it up here.</p>
          {canUsb ? (
            <>
              <Button kind="secondary" onClick={startUsbNow}>Set up over USB</Button>
              <Button kind="ghost" onClick={() => setMode("firmware")}>New or blank Keyboard? Install the firmware first</Button>
            </>
          ) : noSerial}
        </div>
      ) : null}
    </Sheet>
  );
}

/** One UsbSetup per open sheet, made on first use (StrictMode safe) and closed with the sheet, port and all. */
function useUsbSetup(phone: PhoneSummary) {
  const qc = useQueryClient();
  const ref = useRef<UsbSetupFlow | null>(null);
  const live = useRef(phone);
  live.current = phone;
  const [state, setState] = useState<UsbState | null>(null);
  useEffect(() => () => {
    const f = ref.current;
    ref.current = null;
    void f?.close();
  }, []);
  const flow = () => {
    if (!ref.current) {
      // One firmware source per sheet: it fetches the hub's manifest once, starting now, while the port list is open.
      const firmware = usbFirmware();
      void firmware?.latest().catch(() => null);
      const f = new UsbSetup({
        phoneId: phone.id,
        api,
        open: openClickerLink,
        firmware,
        timing: usbOpenerTiming(),
        livePhone: () => live.current,
        onChanged: () => {
          void qc.invalidateQueries({ queryKey: keys.phones });
          void qc.invalidateQueries({ queryKey: keys.clickers });
        },
      });
      f.subscribe(() => setState(f.get()));
      ref.current = f;
      setState(f.get());
    }
    return ref.current;
  };
  return { state, flow };
}

/** The sentence for a Keyboard that never answered. */
function noAnswerWords(stage: Extract<UsbStage, { k: "no_answer" }>, phone: PhoneSummary): string {
  if (stage.why === "dropped") return stage.firmware ? WORDS.restarting : WORDS.droppedNoFirmware;
  if (stage.why === "unopened") return stage.firmware ? WORDS.unopened : WORDS.cantOpen;
  return stage.firmware ? WORDS.noFirmware : WORDS.needsUpdate(phone.name);
}

function UsbPanel({ phone, state, flow, ready, onFirmware }: { phone: PhoneSummary; state: UsbState | null; flow: () => UsbSetupFlow;
  ready: boolean; onFirmware: () => void }) {
  const stage = state?.stage ?? { k: "idle" as const };
  const records = usbChecklist(phone, state?.local ?? {}, state?.clickerId ?? null);
  const atPhone = stage.k === "phone";
  const hint = (s: SetupStep, st: StampState): string | undefined => {
    if (PHONE_ONLY.has(s)) {
      return st === "current" && atPhone ? `Waiting for ${phone.name}` : `Finishes on ${phone.name}`;
    }
    if (st !== "current") return undefined;
    if (s === "clicker_wifi" && stage.k === "wifi") return "Choose the Wi-Fi network for the Phonepilot Keyboard";
    if (s === "clicker_online" && stage.k === "working") return "The Phonepilot Keyboard is connecting to Phonepilot…";
    return undefined;
  };

  // The button that opened this panel is gone: keep focus inside the sheet.
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = box.current;
    if (el && !el.closest(".sheet")?.contains(document.activeElement)) el.focus();
  }, []);

  return (
    <div className="usb-setup" ref={box} tabIndex={-1}>
      {state?.name ? (
        <p className="usb-name"><ClickerGlyph state="base" size={24} /> {state.name}</p>
      ) : null}
      {stage.k === "idle" ? (
        <div className="usb-step">
          <p>Plug the Phonepilot Keyboard into this computer with a USB cable. Then choose it in the list your browser shows.</p>
          <Button kind="primary" onClick={() => void flow().start()}>Choose the Phonepilot Keyboard</Button>
          <Button kind="ghost" onClick={onFirmware}>New or blank Keyboard? Install the firmware first</Button>
        </div>
      ) : null}
      {stage.k === "choosing" ? <p className="muted" role="status">Choose the Phonepilot Keyboard in the list your browser shows.</p> : null}
      {stage.k === "connecting" ? <p className="muted" role="status">Connecting to the Phonepilot Keyboard…</p> : null}
      {stage.k === "working" ? <p className="muted" role="status">{stage.line}</p> : null}
      {stage.k === "update_offer" ? (
        <div className="usb-step">
          <p><strong>{WORDS.updateOffer(stage.from, stage.to)}</strong></p>
          <p className="muted">{WORDS.updateKeeps}</p>
          <div className="card-actions">
            <Button kind="primary" onClick={() => flow().acceptUpdate()}>Update now</Button>
            <Button kind="secondary" onClick={() => flow().declineUpdate()}>Not now</Button>
          </div>
        </div>
      ) : null}
      {stage.k === "flashing" ? <FlashProgressView phase={stage.phase} pct={stage.pct} /> : null}
      {stage.k === "no_answer" ? (
        <div className="usb-step">
          <p className="inline-error" role="alert">{noAnswerWords(stage, phone)}</p>
          {stage.firmware ? (
            <div className="card-actions">
              <Button kind="primary" onClick={() => void flow().installFirmware()}>Install Phonepilot firmware</Button>
              <Button kind="secondary" onClick={() => void flow().start()}>Try again</Button>
            </div>
          ) : (
            <Button kind="secondary" onClick={() => void flow().start()}>Try again</Button>
          )}
        </div>
      ) : null}
      {stage.k === "lost" ? (
        <div className="usb-step">
          <p className="inline-error" role="alert">{stage.restarted ? WORDS.restarted : WORDS.unplugged}</p>
          <Button kind="primary" onClick={() => void flow().start()}>Connect again</Button>
        </div>
      ) : null}
      {stage.k === "failed" ? (
        <div className="usb-step">
          <p className="inline-error" role="alert">{stage.message}</p>
          <Button kind="primary" onClick={() => void flow().retry()}>Try again</Button>
        </div>
      ) : null}
      {stage.k === "wifi" ? <WifiForm ask={stage.ask} onJoin={(s, p) => flow().joinWifi(s, p)} onRescan={() => flow().rescan()} /> : null}
      {atPhone && !ready ? <PhoneStep phone={phone} state={state!} onPair={() => void flow().pairAgain()} /> : null}
      {ready ? <p className="add-next" role="status">Ready. The AI can tap and type on this phone.</p> : null}
      <SetupSteps phone={phone} steps={USB_STEPS} records={records} hint={hint} failedHint="That didn't work. Try again." />
    </div>
  );
}

function PhoneStep({ phone, state, onPair }: { phone: PhoneSummary; state: UsbState; onPair: () => void }) {
  const [, tick] = useState(0);
  const since = state.pairingSince;
  useEffect(() => {
    if (since === null) return;
    const left = since + PAIRING_MS - Date.now();
    if (left <= 0) return;
    const t = setTimeout(() => tick((n) => n + 1), left + 50);
    return () => clearTimeout(t);
  }, [since]);
  const pairing = state.pairing ?? (since !== null && Date.now() - since < PAIRING_MS);
  return (
    <div className="usb-step" role="status">
      {!phone.online ? <p><strong>Open Phonepilot on {phone.name} to finish.</strong></p> : null}
      <p><strong>{finishOnPhone(phone.platform)}</strong></p>
      <p className="muted">{pairing ? "The Phonepilot Keyboard is in pairing mode for 2 minutes." : "Pairing mode is off."}</p>
      <Button kind="secondary" size="sm" onClick={onPair}>Turn on pairing mode again</Button>
    </div>
  );
}

const OTHER = "\u0000other";

function WifiForm({ ask, onJoin, onRescan }: { ask: { networks: WifiNetwork[] | null; error: string | null; joining: string | null };
  onJoin: (ssid: string, password: string) => void; onRescan: () => void }) {
  const nets = ask.networks;
  const [pick, setPick] = useState<string | null>(null);
  const [other, setOther] = useState("");
  const [password, setPassword] = useState("");
  const chosen = pick === OTHER || (pick !== null && nets?.some((n) => n.ssid === pick)) ? pick! : (nets?.[0]?.ssid ?? OTHER);
  const isOther = chosen === OTHER;
  const net = nets?.find((n) => n.ssid === chosen);
  const secure = isOther || !!net?.secure;
  const ssid = isOther ? other : chosen;
  const busy = !!ask.joining;
  const ok = !busy && canJoin(ssid, secure ? password : "", !!net?.secure, isOther);

  if (!nets) return <p className="muted" role="status">Looking for Wi-Fi networks…</p>;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (ok) onJoin(ssid, secure ? password : "");
  };
  return (
    <form className="wifi-form" onSubmit={submit} aria-label="Wi-Fi for the Phonepilot Keyboard">
      <fieldset className="wifi-list" disabled={busy}>
        <legend className="label">Choose the Wi-Fi network for the Phonepilot Keyboard</legend>
        {nets.map((n) => (
          <label key={n.ssid} className="wifi-row">
            <input type="radio" name="wifi" value={n.ssid} checked={chosen === n.ssid} onChange={() => setPick(n.ssid)}
              aria-label={n.secure ? n.ssid : `${n.ssid}, open network`} />
            <span className="pick-text">
              <span className="pick-name">{n.ssid}</span>
              {!n.secure ? <span className="pick-line">Open network</span> : null}
            </span>
          </label>
        ))}
        <label className="wifi-row">
          <input type="radio" name="wifi" value="other" checked={isOther} onChange={() => setPick(OTHER)} />
          <span className="pick-text"><span className="pick-name">Other network</span></span>
        </label>
      </fieldset>
      {isOther ? (
        <label className="field">
          <span className="label">Network name</span>
          <input value={other} maxLength={32} disabled={busy} autoComplete="off" onChange={(e) => setOther(e.target.value)} />
        </label>
      ) : null}
      {secure ? (
        <label className="field">
          <span className="label">Wi-Fi password</span>
          <input type="password" value={password} maxLength={63} disabled={busy} autoComplete="off" onChange={(e) => setPassword(e.target.value)} />
        </label>
      ) : null}
      <p className="muted">The Phonepilot Keyboard needs a 2.4 GHz network.</p>
      {ask.error ? <p className="inline-error" role="alert">{ask.error}</p> : null}
      {busy ? <p className="muted" role="status">Joining {ask.joining}…</p> : null}
      <div className="card-actions">
        <Button kind="primary" type="submit" disabled={!ok} busy={busy}>Join</Button>
        <Button kind="secondary" disabled={busy} onClick={onRescan}>Scan again</Button>
      </div>
    </form>
  );
}
