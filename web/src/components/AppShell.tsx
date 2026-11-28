// The app window: sidebar | main pane (| right panel, inside the conversation). No page scroll; panes scroll on their
// own. Below 768 px one pane at a time: "/" is the phone list and a phone pushes its conversation.
import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { Outlet, useLocation, useNavigate } from "react-router";
import { usePhones } from "../api";
import { useLiveSync } from "../live";
import { getPanelOpen, getLastPhone, setPanelOpen } from "../prefs";
import { AddPhoneSheet } from "./AddPhoneSheet";
import { AttachSheet } from "./AttachSheet";
import { focusComposer, modKey } from "./Composer";
import { FirmwareSheet } from "./FirmwareSheet";
import { sheetOpen } from "./Sheet";
import { Sidebar } from "./Sidebar";
import { Switcher, type SwitcherCommand } from "./Switcher";

/**
 * `usb`: open Attach Clicker straight into setting the Clicker up over USB; `reuse`: and connect on the port the
 * firmware installer just used. `firmware`: Install or update firmware (from a phone's page, it can carry on to Set up
 * over USB for that phone).
 */
type Shell = {
  addPhone: () => void;
  attach: (phoneId: string, opts?: { usb?: boolean; reuse?: boolean }) => void;
  firmware: (phoneId?: string) => void;
  switcher: () => void;
};
const ShellContext = createContext<Shell>({ addPhone: () => undefined, attach: () => undefined, firmware: () => undefined, switcher: () => undefined });
export const useShell = () => useContext(ShellContext);

/** Fired on window to stop the task on the open phone (⌘.). */
export const STOP_TASK = "esp:stop-task";

export function useMedia(query: string): boolean {
  const get = () => typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia(query).matches;
  const [match, setMatch] = useState(get);
  useEffect(() => {
    if (typeof window.matchMedia !== "function") return;
    const m = window.matchMedia(query);
    const on = () => setMatch(m.matches);
    on();
    m.addEventListener("change", on);
    return () => m.removeEventListener("change", on);
  }, [query]);
  return match;
}

export const useCompact = () => !useMedia("(min-width: 768px)");

export function AppShell() {
  const phones = usePhones();
  const navigate = useNavigate();
  const location = useLocation();
  const compact = useCompact();
  const [adding, setAdding] = useState(false);
  const [attachFor, setAttachFor] = useState<{ id: string; usb: boolean; reuse?: boolean } | null>(null);
  const [firmwareFor, setFirmwareFor] = useState<{ phoneId?: string } | null>(null);
  const [switcher, setSwitcher] = useState(false);
  const list = phones.data?.phones ?? [];

  const openPhone = useCallback((phoneId: string) => navigate(`/phones/${encodeURIComponent(phoneId)}`), [navigate]);
  useLiveSync(openPhone);

  const shell = useMemo<Shell>(() => ({
    addPhone: () => setAdding(true),
    attach: (id, opts) => setAttachFor({ id, usb: !!opts?.usb, reuse: !!opts?.reuse }),
    firmware: (phoneId) => setFirmwareFor({ phoneId }),
    switcher: () => setSwitcher(true),
  }), []);

  const newTask = useCallback(() => {
    const onPhone = location.pathname.startsWith("/phones/");
    if (!onPhone) {
      if (!phones.isSuccess) return;
      const target = list.find((p) => p.id === getLastPhone())?.id ?? list[0]?.id;
      if (!target) return setAdding(true);
      openPhone(target);
    }
    setTimeout(focusComposer, 0);
  }, [location.pathname, list, openPhone, phones.isSuccess]);

  // ⌘K switcher, ⌘N new task, ⌘. stop. Esc belongs to the top sheet (Sheet.tsx) or the panel (PhoneView).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey;
      if (!mod) return;
      const k = e.key.toLowerCase();
      if (k === "k") {
        e.preventDefault();
        setSwitcher((v) => !v);
      } else if (k === "n" && !sheetOpen()) {
        e.preventDefault();
        newTask();
      } else if (e.key === "." && !sheetOpen()) {
        e.preventDefault();
        window.dispatchEvent(new Event(STOP_TASK));
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [newTask]);

  const commands: SwitcherCommand[] = [
    { id: "new", label: "New task", keys: `${modKey()}N`, run: newTask },
    { id: "add", label: "Add phone", run: () => setAdding(true) },
    { id: "panel", label: "Show or hide the phone panel", run: () => setPanelOpen(!getPanelOpen()) },
    { id: "routines", label: "Routines", run: () => navigate("/routines") },
    { id: "history", label: "History", run: () => navigate("/history") },
    { id: "settings", label: "Settings", run: () => navigate("/settings") },
  ];

  // Compact: "/" is the phone list (unless there are no phones yet: then the first-run card).
  const listView = compact && location.pathname === "/" && list.length > 0;
  const attachPhone = attachFor ? list.find((p) => p.id === attachFor.id) : undefined;

  return (
    <ShellContext.Provider value={shell}>
      <div className="app" data-view={listView ? "list" : "main"} data-empty={phones.isSuccess && list.length === 0 ? "true" : undefined}>
        <Sidebar phones={list} onAddPhone={() => setAdding(true)} />
        <main className="main-pane">
          <Outlet />
        </main>
      </div>
      {adding ? <AddPhoneSheet onClose={() => setAdding(false)} /> : null}
      {attachPhone ? <AttachSheet key={attachPhone.id} phone={attachPhone} usb={attachFor?.usb} reuse={attachFor?.reuse} onClose={() => setAttachFor(null)} /> : null}
      {firmwareFor ? (
        <FirmwareSheet onClose={() => setFirmwareFor(null)} onContinue={firmwareFor.phoneId ? () => {
          const id = firmwareFor.phoneId!;
          setFirmwareFor(null);
          setAttachFor({ id, usb: true, reuse: true });
        } : undefined} />
      ) : null}
      {switcher ? <Switcher phones={list} commands={commands} onPhone={openPhone} onClose={() => setSwitcher(false)} /> : null}
    </ShellContext.Provider>
  );
}
