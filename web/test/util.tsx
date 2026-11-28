import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, useLocation } from "react-router";
import { AppRoutes } from "../src/App";
import { createMockDb, type MockDb, type Scenario } from "../src/mocks/db";
import { createMock } from "../src/mocks/handlers";
import { server } from "./setup";

export type Call = { method: string; path: string; body: unknown };

/** Installs fresh handlers over a fresh db (a scenario name or a db) and records every /api request. */
export function mock(dbOrScenario: MockDb | Scenario = "two-phones") {
  const db = typeof dbOrScenario === "string" ? createMockDb(dbOrScenario) : dbOrScenario;
  db.bringUpStepMs = 5;
  const m = createMock(db, { autoplay: false, usbSpeed: 0.02 });
  const calls: Call[] = [];
  server.use(...m.handlers);
  server.events.removeAllListeners("request:start");
  server.events.on("request:start", async ({ request }) => {
    const url = new URL(request.url);
    if (!url.pathname.startsWith("/api/")) return;
    let body: unknown = undefined;
    try {
      body = await request.clone().json();
    } catch {
      body = undefined;
    }
    calls.push({ method: request.method, path: url.pathname + url.search, body });
  });
  return { ...m, calls, posts: (path: string) => calls.filter((c) => c.method === "POST" && c.path === path) };
}

let currentPath = "";
function PathProbe() {
  const loc = useLocation();
  currentPath = loc.pathname;
  return null;
}
/** The router's current path. */
export const path = () => currentPath;

export function setWidth(w: number) {
  Object.defineProperty(window, "innerWidth", { configurable: true, value: w });
}

export function renderApp(at: string) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 0 }, mutations: { retry: false } } });
  const user = userEvent.setup();
  const utils = render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[at]}>
        <AppRoutes />
        <PathProbe />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return { ...utils, user, qc };
}

/** UI words only (docs/prompts/2026-11-14-clarity-overhaul.md): none of these may be visible. */
export const BANNED = /\b(rigs?|boards?|bridges?|hubs?|runners?|tokens?|devices?|touch mode|abs_mouse|pointer mode)\b/i;
