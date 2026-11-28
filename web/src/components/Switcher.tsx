// ⌘K: jump to a phone or run a command. Arrow keys move, Enter picks, Esc closes.
import type { PhoneSummary } from "@phonepilot/contracts";
import { type KeyboardEvent, useMemo, useState } from "react";
import { rowLine } from "../phones";
import { modKey } from "./Composer";
import { Sheet } from "./Sheet";
import { ClickerGlyph, glyphFor } from "./ui";

export type SwitcherCommand = { id: string; label: string; keys?: string; run: () => void };

export function Switcher({ phones, commands, onPhone, onClose }: {
  phones: PhoneSummary[]; commands: SwitcherCommand[]; onPhone: (id: string) => void; onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const items = useMemo(() => {
    const q = query.trim().toLowerCase();
    const ph = phones.filter((p) => !q || p.name.toLowerCase().includes(q))
      .map((p) => ({ id: `phone:${p.id}`, label: p.name, sub: rowLine(p).text, phone: p, run: () => onPhone(p.id) }));
    const cmds = commands.filter((c) => !q || c.label.toLowerCase().includes(q)).map((c) => ({ ...c, sub: undefined, phone: undefined }));
    return [...ph, ...cmds];
  }, [query, phones, commands, onPhone]);
  const at = Math.min(index, Math.max(0, items.length - 1));

  const pick = (i: number) => {
    const item = items[i];
    if (!item) return;
    onClose();
    item.run();
  };
  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setIndex((at + 1) % Math.max(1, items.length));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setIndex((at - 1 + items.length) % Math.max(1, items.length));
    } else if (e.key === "Enter") {
      e.preventDefault();
      pick(at);
    }
  };

  return (
    <Sheet title="Go to" label="Switch phone or run a command" onClose={onClose} className="switcher" initialFocus="input">
      <input className="switcher-input" placeholder="Phone or command" value={query} aria-label="Phone or command" role="combobox"
        aria-expanded aria-controls="switcher-list" aria-activedescendant={items[at] ? `sw-${at}` : undefined}
        onChange={(e) => {
          setQuery(e.target.value);
          setIndex(0);
        }} onKeyDown={onKey} />
      <ul id="switcher-list" className="switcher-list" role="listbox" aria-label="Results">
        {items.map((item, i) => (
          <li key={item.id} id={`sw-${i}`} role="option" aria-selected={i === at} className="switcher-item"
            onMouseEnter={() => setIndex(i)} onClick={() => pick(i)}>
            {item.phone ? <ClickerGlyph state={glyphFor(item.phone.clicker.state)} size={16} /> : <span className="switcher-cmd" aria-hidden>›</span>}
            <span className="switcher-label">{item.label}</span>
            {item.sub ? <span className="switcher-sub">{item.sub}</span> : null}
            {"keys" in item && item.keys ? <kbd className="mono">{item.keys}</kbd> : null}
          </li>
        ))}
        {items.length === 0 ? <li className="switcher-empty">Nothing matches.</li> : null}
      </ul>
      <p className="switcher-hint mono">{modKey()}K · ↑↓ · ↵ · Esc</p>
    </Sheet>
  );
}
