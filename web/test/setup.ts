import "@testing-library/jest-dom/vitest";
import { cleanup } from "@testing-library/react";
import { setupServer } from "msw/node";
import { afterAll, afterEach, beforeAll, beforeEach, vi } from "vitest";
import { resetLive } from "../src/live";
import { resetFrameLoops } from "../src/liveFrames";
import { resetNotified } from "../src/notify";
import { resetPrefs } from "../src/prefs";
import { setUsbOpener } from "../src/serial";
import { resetPhoneChannels } from "../src/ws";

// Node 22+ has its own `localStorage` global (undefined without --localstorage-file), which hides jsdom's.
if (typeof globalThis.localStorage === "undefined") {
  const data = new Map<string, string>();
  const storage: Storage = {
    get length() { return data.size; },
    clear: () => data.clear(),
    getItem: (k) => data.get(k) ?? null,
    key: (i) => [...data.keys()][i] ?? null,
    removeItem: (k) => void data.delete(k),
    setItem: (k, v) => void data.set(k, String(v)),
  };
  Object.defineProperty(globalThis, "localStorage", { value: storage, configurable: true });
}

/** matchMedia against window.innerWidth (tests set the width with setWidth in test/util.tsx). */
function matches(query: string): boolean {
  const w = window.innerWidth;
  return query.split(" and ").every((part) => {
    const min = /min-width:\s*(\d+)px/.exec(part);
    const max = /max-width:\s*(\d+)px/.exec(part);
    if (min) return w >= Number(min[1]);
    if (max) return w <= Number(max[1]);
    return false;
  });
}
Object.defineProperty(window, "matchMedia", {
  configurable: true,
  value: (query: string) => ({
    media: query, get matches() { return matches(query); }, onchange: null,
    addEventListener: () => undefined, removeEventListener: () => undefined, addListener: () => undefined, removeListener: () => undefined,
    dispatchEvent: () => false,
  }),
});

/** Desktop notifications, recorded. */
export class FakeNotification {
  static permission: NotificationPermission = "default";
  static requestPermission = vi.fn(async () => {
    FakeNotification.permission = "granted";
    return "granted" as NotificationPermission;
  });
  static shown: Array<{ title: string; body?: string }> = [];
  onclick: (() => void) | null = null;
  constructor(readonly title: string, opts?: NotificationOptions) {
    FakeNotification.shown.push({ title, body: opts?.body });
  }
  close() {}
}
Object.defineProperty(window, "Notification", { configurable: true, value: FakeNotification });

/** jsdom has no object URLs: live frames get a readable stand-in (blob:live/<n>), and revokes are recorded. */
let blobN = 0;
export const revokedUrls: string[] = [];
Object.defineProperty(URL, "createObjectURL", { configurable: true, value: () => `blob:live/${++blobN}` });
Object.defineProperty(URL, "revokeObjectURL", { configurable: true, value: (u: string) => void revokedUrls.push(u) });

/** One MSW server for the run; each test installs its own handlers (with a fresh db) via `mock()` in test/util.tsx. */
export const server = setupServer();

beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
beforeEach(() => {
  Object.defineProperty(window, "innerWidth", { configurable: true, value: 1440 });
  FakeNotification.permission = "default";
  FakeNotification.shown = [];
  FakeNotification.requestPermission.mockClear();
});
afterEach(() => {
  cleanup();
  resetFrameLoops();
  server.resetHandlers();
  resetPhoneChannels();
  resetLive();
  resetPrefs();
  resetNotified();
  setUsbOpener(null);
});
afterAll(() => server.close());
