// Attach Clicker from the computer (decisions §4.3): pick one of the account's Clickers; the phone then shows one
// prompt to finish the Bluetooth link, and the card says "Finish on the phone" until it has.
import type { ClickerSummary, PhoneSummary } from "@esp-auto/contracts";
import { useAttach, useClickers, usePhones } from "../api";
import { errorText } from "../errors";
import { Sheet } from "./Sheet";
import { ClickerGlyph } from "./ui";

export function clickerPickLine(c: ClickerSummary, phones: PhoneSummary[]): string {
  if (!c.online) return "Offline";
  if (c.activePhoneId) return `On ${phones.find((p) => p.id === c.activePhoneId)?.name ?? "another phone"}`;
  return "Not attached";
}

export function AttachSheet({ phone, onClose }: { phone: PhoneSummary; onClose: () => void }) {
  const clickers = useClickers();
  const phones = usePhones();
  const attach = useAttach(phone.id);
  const list = clickers.data?.clickers ?? [];

  return (
    <Sheet title="Attach Clicker" onClose={onClose}>
      <p className="sheet-lede">Pick the Clicker for {phone.name}. Then finish on the phone: it asks once to pair over Bluetooth.</p>
      {attach.error ? <p className="inline-error" role="alert">{errorText(attach.error)}</p> : null}
      {clickers.error ? <p className="inline-error" role="alert">{errorText(clickers.error)}</p> : null}
      {clickers.isPending ? <p className="muted">Looking for your Clickers…</p> : null}
      {clickers.data && list.length === 0 ? (
        <div className="empty-note">
          <ClickerGlyph state="base" size={48} />
          <p><strong>No Clicker in your account yet.</strong></p>
          <p className="muted">Plug in the Clicker, open PhoneBridge on {phone.name} and tap Attach Clicker. It sets the new Clicker up over Bluetooth.</p>
        </div>
      ) : null}
      {list.length ? (
        <ul className="pick-list" aria-label="Your Clickers">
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
    </Sheet>
  );
}
