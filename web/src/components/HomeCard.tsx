// "Leave it at home": what a phone needs so it can be used from here with nobody there. Its unlock code (kept on the
// Clicker, never on Phonepilot), an iPhone's screen sharing starting by itself (Teach), whether Phonepilot switches an
// iPhone's AssistiveTouch itself, and a short checklist.
import type { PhoneSummary } from "@phonepilot/contracts";
import { useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { api, errorCode, patchPhone, useLearnShare, useSetHands } from "../api";
import { sentenceText } from "../errors";
import { cancelPick, startPick, usePicking } from "../liveFrames";
import { Button, Card } from "./ui";

const PRINTABLE = /^[\x20-\x7E]*$/;

/**
 * The unlock code: a write-only field. The code lives only in the input until Save, then only in that one request;
 * the field is cleared as it goes, and nothing about it is kept in React state or the query cache.
 */
function UnlockCode({ phone }: { phone: PhoneSummary }) {
  const qc = useQueryClient();
  const input = useRef<HTMLInputElement>(null);
  const [filled, setFilled] = useState(false);
  const [busy, setBusy] = useState<"save" | "forget" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  if (!phone.unlock.supported) {
    if (phone.clicker.state === "none") return null;
    return <p className="home-line">Update the Phonepilot Keyboard to 0.3.5 to unlock this phone by itself.</p>;
  }

  const submit = async (code: string) => {
    setError(null);
    setDone(null);
    setBusy(code === "" ? "forget" : "save");
    try {
      await api.setPasscode(phone.id, code);
      patchPhone(qc, phone.id, (p) => ({ ...p, unlock: { ...p.unlock, saved: code !== "" } }));
      setDone(code === "" ? "Forgotten. The Phonepilot Keyboard no longer has a code for this phone." : "Saved on the Phonepilot Keyboard.");
    } catch (e) {
      setError(sentenceText(e));
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="home-section">
      <h3 className="home-title">Unlock code <span className="home-state">{phone.unlock.saved ? "Saved on the Phonepilot Keyboard" : "Not saved"}</span></h3>
      <p className="home-line">The Phonepilot Keyboard keeps it, not Phonepilot, and types it when {phone.name} is locked. It is never shown again.</p>
      <form className="home-code" onSubmit={(e) => {
        e.preventDefault();
        const el = input.current;
        if (!el) return;
        const code = el.value;
        if (!code) return;
        if (!PRINTABLE.test(code) || code.length > 64) {
          setError("The Phonepilot Keyboard can type only plain letters, numbers and symbols, up to 64 of them.");
          return;
        }
        // The code leaves the page in this request only: the field is emptied before it goes.
        el.value = "";
        setFilled(false);
        void submit(code);
      }}>
        <label className="field">
          <span className="label">{phone.unlock.saved ? "New unlock code" : "Unlock code"}</span>
          <input ref={input} id={`unlock-code-${phone.id}`} type="password" autoComplete="new-password" inputMode="text" maxLength={64}
            spellCheck={false} data-1p-ignore data-lpignore="true" onInput={(e) => setFilled(e.currentTarget.value !== "")} />
        </label>
        <div className="card-actions">
          <Button kind="primary" size="sm" type="submit" disabled={!filled} busy={busy === "save"}>Save</Button>
          {phone.unlock.saved ? (
            <Button kind="secondary" size="sm" busy={busy === "forget"} onClick={() => void submit("")}>Forget</Button>
          ) : null}
        </div>
      </form>
      {done ? <p className="home-line" role="status">{done}</p> : null}
      {error ? <p className="inline-error" role="alert">{error}</p> : null}
    </div>
  );
}

/** iPhone only: screen sharing starts by itself once Phonepilot knows where Start Sharing is (Teach). */
function AutoShare({ phone }: { phone: PhoneSummary }) {
  const learn = useLearnShare(phone.id);
  const picking = usePicking(phone.id);
  const [again, setAgain] = useState(false);
  if (phone.platform !== "ios" || phone.autoShare === "not_needed") return null;
  const err = learn.error;
  // The point can be given by hand when Teach couldn't find the button itself but the screen is coming through.
  const byHand = !!err && !["phone_offline", "bridge_offline", "needs_clicker", "network_error", "unauthorized"].includes(errorCode(err));
  const teach = (
    <Button kind="secondary" size="sm" busy={learn.isPending} onClick={() => learn.mutate(undefined, { onSuccess: () => setAgain(false) })}>
      {learn.isPending ? "Teaching…" : "Teach"}
    </Button>
  );

  if (phone.autoShare === "ready" && !again) {
    return (
      <div className="home-section">
        <p className="home-line">Screen sharing starts by itself. <Button kind="ghost" size="sm" onClick={() => setAgain(true)}>Teach again</Button></p>
      </div>
    );
  }
  return (
    <div className="home-section">
      <h3 className="home-title">Start screen sharing by itself</h3>
      <p className="home-line">Start sharing once by hand: on {phone.name}, open Phonepilot and tap Show screen to the AI.</p>
      <p className="home-line">Then press Teach, and Phonepilot learns where Start Sharing is.</p>
      <div className="card-actions">
        {teach}
        {byHand && !picking ? (
          <Button kind="ghost" size="sm" onClick={() => startPick(phone.id, (p) => learn.mutate(p))}>Show it on the screen</Button>
        ) : null}
        {picking ? <Button kind="ghost" size="sm" onClick={() => cancelPick(phone.id)}>Cancel</Button> : null}
      </div>
      {err ? <p className="inline-error" role="alert">{sentenceText(err)}</p> : null}
      {byHand && !picking ? <p className="home-line">If Start Sharing is on the screen above, you can show where it is instead.</p> : null}
    </div>
  );
}

/**
 * iPhone only: iOS follows the Keyboard's taps only while AssistiveTouch is on. By default the owner keeps it on and
 * Phonepilot leaves it alone; an owner who made the two Shortcuts (docs/setup.md) can let Phonepilot switch it.
 */
function Hands({ phone }: { phone: PhoneSummary }) {
  const set = useSetHands(phone.id);
  if (!phone.hands) return null;
  const auto = phone.hands.auto;
  return (
    <div className="home-section">
      <h3 className="home-title">AssistiveTouch <span className="home-state">{auto ? "Switched by Phonepilot" : "Left as it is"}</span></h3>
      <p className="home-line">
        {auto
          ? `Phonepilot turns it on with the Phonepilot Hands On shortcut before it taps on ${phone.name}, and off with Phonepilot Hands Off when it is done.`
          : `Phonepilot leaves it as it is. Keep it on (Settings → Accessibility → Touch → AssistiveTouch), or Phonepilot can't tap on ${phone.name}.`}
      </p>
      <div className="card-actions">
        <Button kind="secondary" size="sm" busy={set.isPending} onClick={() => set.mutate(!auto)}>
          {auto ? "I keep it on" : "Switch it for me"}
        </Button>
      </div>
      {set.error ? <p className="inline-error" role="alert">{sentenceText(set.error)}</p> : null}
    </div>
  );
}

/** Four lines at most: what keeps a phone usable when nobody is with it. */
function Checklist({ phone }: { phone: PhoneSummary }) {
  const lines = phone.platform === "ios"
    ? ["Keep it on its charger.", "Set Auto-Lock to Never (Settings → Display & Brightness). Locking can end screen sharing.",
      "Keep the Phonepilot Keyboard plugged in, near the iPhone."]
    : ["Keep it on its charger.", "Nothing to start by hand: Phonepilot wakes the screen itself.", "Keep the Phonepilot Keyboard plugged in, near the phone."];
  return (
    <ul className="home-checklist" aria-label="For a phone that stays at home">
      {lines.map((l) => <li key={l}>{l}</li>)}
    </ul>
  );
}

export function HomeCard({ phone }: { phone: PhoneSummary }) {
  return (
    <Card label="Leave it at home" className="home-card">
      <UnlockCode phone={phone} />
      <AutoShare phone={phone} />
      <Hands phone={phone} />
      <Checklist phone={phone} />
    </Card>
  );
}
