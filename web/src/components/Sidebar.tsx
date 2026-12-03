// The sidebar: Add phone, one row per phone (live mini screen, name, last activity, Clicker glyph, unread), and
// Routines / History / Settings at the bottom (system.md § Sidebar).
import type { PhoneSummary } from "@phonepilot/contracts";
import { History, Plus, Repeat, Settings } from "lucide-react";
import { useEffect, useRef } from "react";
import { NavLink, useParams } from "react-router";
import { api } from "../api";
import { formatWhen } from "../format";
import { isPanelPolling, setLatestFrame, useLatestFrame, useUnread } from "../live";
import { useLiveFrame } from "../liveFrames";
import { clickerLine, DOT_LABEL, dotState, rowLine } from "../phones";
import { MiniScreen } from "./Screen";
import { Button, ClickerGlyph, glyphFor, LogoMark, TypingSquares, UnreadBadge } from "./ui";

/** Mini screens refresh while the window is visible, at most this often per phone (system.md § Mini screen). */
const AVATAR_REFRESH_MS = 15_000;

function useAvatarRefresh(phones: PhoneSummary[]) {
  const last = useRef(new Map<string, number>());
  const list = useRef(phones);
  list.current = phones;
  useEffect(() => {
    let stopped = false;
    const tick = async () => {
      if (typeof document !== "undefined" && document.visibilityState !== "visible") return;
      for (const p of list.current) {
        if (stopped) return;
        // A phone that is working streams its screen with the task already; the open phone's panel refreshes it faster.
        if (!p.online || p.activeRunId || isPanelPolling(p.id) || Date.now() - (last.current.get(p.id) ?? 0) < AVATAR_REFRESH_MS) continue;
        last.current.set(p.id, Date.now());
        try {
          const { frame } = await api.snapshot(p.id);
          setLatestFrame(p.id, { frameKey: frame.frameKey, w: frame.w, h: frame.h, ts: frame.ts });
        } catch {
          // Not sharing its screen right now: keep the last one.
        }
      }
    };
    void tick();
    const t = setInterval(() => void tick(), AVATAR_REFRESH_MS / 3);
    return () => {
      stopped = true;
      clearInterval(t);
    };
  }, []);
}

function PhoneRow({ phone, unread, selected }: { phone: PhoneSummary; unread: number; selected: boolean }) {
  const frame = useLatestFrame(phone.id);
  const live = useLiveFrame(phone.id);
  const liveSrc = live && (!frame || live.ts >= frame.ts) ? live.url : null;
  const line = rowLine(phone);
  const state = dotState(phone);
  const when = phone.lastActivity?.at ?? null;
  const label = [phone.name, DOT_LABEL[state], clickerLine(phone), unread ? `${unread} unread` : null].filter(Boolean).join(", ");
  return (
    <li>
      <NavLink to={`/phones/${encodeURIComponent(phone.id)}`} className="phone-row" aria-label={label} aria-current={selected ? "page" : undefined}
        data-unread={unread > 0 ? "true" : undefined} data-state={state}>
        <MiniScreen phone={phone} frameKey={frame?.frameKey ?? null} src={liveSrc} />
        <span className="row-main">
          <span className="row-name">{phone.name}</span>
          <span className="row-line" data-tone={line.tone}>
            {line.tone === "working" ? <TypingSquares mini /> : null}
            <span className="row-line-text">{line.text}</span>
          </span>
        </span>
        <span className="row-side">
          <span className="row-time">{when ? formatWhen(when) : ""}</span>
          <span className="row-icons">
            <ClickerGlyph state={glyphFor(phone.clicker.state)} size={16} className="row-glyph" />
            <UnreadBadge count={unread} />
          </span>
        </span>
      </NavLink>
    </li>
  );
}

export function Sidebar({ phones, onAddPhone }: { phones: PhoneSummary[]; onAddPhone: () => void }) {
  const { phoneId } = useParams();
  const unread = useUnread();
  useAvatarRefresh(phones);
  return (
    <aside className="sidebar" aria-label="Phones">
      <header className="sidebar-top">
        <span className="brand"><LogoMark size={34} live /><span className="wordmark">Phonepilot</span></span>
        <Button kind="primary" size="sm" icon={<Plus size={18} />} onClick={onAddPhone}>Add phone</Button>
      </header>
      <nav className="phone-list" aria-label="Your phones">
        {phones.length ? (
          <ul>
            {phones.map((p) => <PhoneRow key={p.id} phone={p} unread={p.id === phoneId ? 0 : (unread[p.id] ?? 0)} selected={p.id === phoneId} />)}
          </ul>
        ) : null}
      </nav>
      <nav className="sidebar-foot" aria-label="Main">
        <NavLink to="/routines" className="nav-row"><Repeat size={20} aria-hidden /><span>Routines</span></NavLink>
        <NavLink to="/history" className="nav-row"><History size={20} aria-hidden /><span>History</span></NavLink>
        <NavLink to="/settings" className="nav-row"><Settings size={20} aria-hidden /><span>Settings</span></NavLink>
      </nav>
    </aside>
  );
}
