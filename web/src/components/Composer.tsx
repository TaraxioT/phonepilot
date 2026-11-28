// The composer, pinned to the bottom of the conversation (system.md § Composer). When the phone can't take a task the
// banner replaces it with the one thing to do.
import type { PhoneSummary } from "@phonepilot/contracts";
import { ArrowUp, Square } from "lucide-react";
import { type KeyboardEvent, useEffect, useRef } from "react";
import { Button, ClickerGlyph } from "./ui";

/** Fired on window to focus the composer (⌘N, "New task" in ⌘K). */
export const FOCUS_COMPOSER = "esp:focus-composer";
/** Set when focus was asked for before a composer was on screen (⌘N from another page): the next one takes it. */
let wantFocus = false;
export const focusComposer = () => {
  wantFocus = true;
  window.dispatchEvent(new Event(FOCUS_COMPOSER));
};

const isMac = () => typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
export const modKey = () => (isMac() ? "⌘" : "Ctrl");

export type ComposerBlock =
  | { kind: "attach"; text: string }
  | { kind: "use"; text: string; update?: string }
  | { kind: "offline"; text: string };

/** What stands between this phone and a task, if anything: no Clicker, a Clicker on another phone, the phone offline. */
export function composerBlock(phone: PhoneSummary, firstClicker: boolean): ComposerBlock | null {
  const c = phone.clicker;
  if (c.state === "none") {
    return { kind: "attach", text: firstClicker ? "Attach a Phonepilot Keyboard so the AI can tap" : "Attach a Phonepilot Keyboard so the AI can work on this phone" };
  }
  if (c.state === "elsewhere") {
    const on = c.onPhone?.name ?? "another phone";
    const kind = phone.platform === "ios" ? "iPhones" : "Android phones";
    return c.updateTo
      ? { kind: "use", text: `Phonepilot Keyboard on ${on}`, update: `Update the Phonepilot Keyboard to ${c.updateTo} to switch between two ${kind}.` }
      : { kind: "use", text: `Phonepilot Keyboard on ${on}` };
  }
  if (!phone.online) return { kind: "offline", text: `${phone.name} is offline. Open Phonepilot on it.` };
  return null;
}

export function Composer({ phone, draft, onDraft, onSend, onStop, working, stopping, chips, block, onAttach, onUseHere, useBusy }: {
  phone: PhoneSummary;
  draft: string;
  onDraft: (v: string) => void;
  onSend: (text: string) => void;
  onStop: () => void;
  working: boolean;
  stopping: boolean;
  chips: string[];
  block: ComposerBlock | null;
  onAttach: () => void;
  onUseHere: () => void;
  useBusy: boolean;
}) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const blocked = block !== null;

  useEffect(() => {
    const focus = () => {
      if (!ref.current) return;
      ref.current.focus();
      wantFocus = false;
    };
    if (wantFocus) focus();
    window.addEventListener(FOCUS_COMPOSER, focus);
    return () => window.removeEventListener(FOCUS_COMPOSER, focus);
  }, [blocked]);

  // Grows with the text up to 8 lines, then scrolls.
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 8 * 23 + 24)}px`;
  }, [draft]);

  if (block) {
    return (
      <div className="composer-wrap">
        <div className="banner card" role="region" aria-label="Composer">
          <ClickerGlyph state={block.kind === "attach" ? "none" : block.kind === "use" ? "elsewhere" : "base"} size={24} className="banner-glyph" />
          <div className="banner-text">
            <p className="banner-title">{block.text}</p>
            {block.kind === "use" && block.update ? <p className="banner-note">{block.update}</p> : null}
          </div>
          {block.kind === "attach" ? <Button kind="primary" onClick={onAttach}>Attach Phonepilot Keyboard</Button> : null}
          {block.kind === "use" && !block.update ? <Button kind="primary" busy={useBusy} onClick={onUseHere}>{useBusy ? "Switching to this phone…" : "Use it here"}</Button> : null}
        </div>
      </div>
    );
  }

  const text = draft.trim();
  const send = () => {
    if (text && !working) onSend(text);
  };
  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      send();
    }
  };

  return (
    <div className="composer-wrap">
      {!working && chips.length ? (
        <ul className="chips" aria-label="Suggestions">
          {chips.map((c) => (
            <li key={c}>
              <button type="button" className="chip" onClick={() => {
                onDraft(c);
                ref.current?.focus();
              }}>{c}</button>
            </li>
          ))}
        </ul>
      ) : null}
      <form className="composer" role="region" aria-label="Composer" onSubmit={(e) => {
        e.preventDefault();
        send();
      }}>
        <textarea ref={ref} className="composer-input" rows={1} value={draft} onChange={(e) => onDraft(e.target.value)} onKeyDown={onKey}
          placeholder={`Tell the AI what to do on ${phone.name}`} aria-label={`Tell the AI what to do on ${phone.name}`} />
        <div className="composer-actions">
          {working ? (
            <Button kind="danger" busy={stopping} icon={<Square size={16} fill="currentColor" />} onClick={onStop}
              title={`Stop (${modKey()}.)`}>Stop</Button>
          ) : (
            <Button kind="primary" type="submit" disabled={!text} icon={<ArrowUp size={18} />} title={`Send (${modKey()}↵)`}>Send</Button>
          )}
          <span className="composer-hint mono" aria-hidden>{working ? `${modKey()}.` : `${modKey()}↵`}</span>
        </div>
      </form>
    </div>
  );
}
