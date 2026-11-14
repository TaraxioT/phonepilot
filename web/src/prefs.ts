// Per-window preferences and local history kept in localStorage: theme, the right panel, which phone was open last,
// when each conversation was last read (unread badges) and the Clicker system messages seen live. Every read and write
// survives a storage that throws (private windows) and the page works without it.
import { useSyncExternalStore } from "react";

const listeners = new Set<() => void>();
const cache = new Map<string, unknown>();

function read<T>(key: string, fallback: T): T {
  if (cache.has(key)) return cache.get(key) as T;
  let value = fallback;
  try {
    const raw = localStorage.getItem(key);
    if (raw !== null) value = JSON.parse(raw) as T;
  } catch {
    value = fallback;
  }
  cache.set(key, value);
  return value;
}

function write<T>(key: string, value: T) {
  cache.set(key, value);
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Storage unavailable: the value lives for this page only.
  }
  for (const l of listeners) l();
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};

function usePref<T>(key: string, fallback: T): T {
  return useSyncExternalStore(subscribe, () => read(key, fallback), () => fallback);
}

/** Test helper. */
export function resetPrefs() {
  cache.clear();
  try {
    localStorage.clear();
  } catch {
    // nothing stored
  }
  for (const l of listeners) l();
}

// ── Theme: System / Light / Dark writes data-theme on <html> (system = no attribute, follows the OS) ──────────────
export type Theme = "system" | "light" | "dark";
const THEME = "esp.theme";
export const getTheme = () => read<Theme>(THEME, "system");
export const useTheme = () => usePref<Theme>(THEME, "system");
export function applyTheme(theme: Theme = getTheme()) {
  const root = document.documentElement;
  if (theme === "system") root.removeAttribute("data-theme");
  else root.setAttribute("data-theme", theme);
}
export function setTheme(theme: Theme) {
  write(THEME, theme);
  applyTheme(theme);
}

// ── The right panel, remembered per window ─────────────────────────────────────────────────────────────────────────
const PANEL = "esp.panel";
export const usePanelOpen = () => usePref<boolean>(PANEL, true);
export const setPanelOpen = (open: boolean) => write(PANEL, open);
export const getPanelOpen = () => read<boolean>(PANEL, true);

// ── The phone opened last (where "/" lands on a wide window) ──────────────────────────────────────────────────────
const LAST_PHONE = "esp.lastPhone";
export const getLastPhone = () => read<string | null>(LAST_PHONE, null);
export const setLastPhone = (phoneId: string) => write(LAST_PHONE, phoneId);

// ── Read state: a task that finished after this time is unread ────────────────────────────────────────────────────
const OPENED = "esp.opened";
type Opened = Record<string, number>;
export const useOpened = () => usePref<Opened>(OPENED, {});
export const getOpened = () => read<Opened>(OPENED, {});
export function markOpened(phoneId: string, at = Date.now()) {
  const opened = getOpened();
  if ((opened[phoneId] ?? 0) >= at) return;
  write(OPENED, { ...opened, [phoneId]: at });
}
/** Phones seen for the first time start read: only tasks that finish from now on count. */
export function adoptPhones(phoneIds: string[], at = Date.now()) {
  const opened = getOpened();
  const missing = phoneIds.filter((id) => opened[id] === undefined);
  if (missing.length) write(OPENED, { ...opened, ...Object.fromEntries(missing.map((id) => [id, at])) });
}

// ── Clicker events seen live, shown as system messages in the conversation ────────────────────────────────────────
export type SystemNote = { at: number; text: string; glyph: "attached" | "elsewhere" | "none" | "base" };
const NOTES = "esp.notes";
const MAX_NOTES = 40;
type Notes = Record<string, SystemNote[]>;
export const useNotes = () => usePref<Notes>(NOTES, {});
export function addNote(phoneId: string, note: SystemNote) {
  const all = read<Notes>(NOTES, {});
  const list = [...(all[phoneId] ?? []), note].slice(-MAX_NOTES);
  write(NOTES, { ...all, [phoneId]: list });
}
export function forgetPhone(phoneId: string) {
  const all = { ...read<Notes>(NOTES, {}) };
  delete all[phoneId];
  write(NOTES, all);
}
