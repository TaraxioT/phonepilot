import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { AppRoutes } from "../src/App";
import { createMockDb, type MockDb } from "../src/mocks/db";
import { createHandlers } from "../src/mocks/handlers";
import { server } from "./setup";

export type Call = { method: string; path: string; body: unknown };

/** Installs fresh handlers over a fresh db and records every /api request. */
export function mock(db: MockDb = createMockDb()) {
  const calls: Call[] = [];
  server.use(...createHandlers(db));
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
  return { db, calls, posts: (path: string) => calls.filter((c) => c.method === "POST" && c.path === path) };
}

export function renderApp(path: string) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 0 }, mutations: { retry: false } } });
  const user = userEvent.setup();
  const utils = render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[path]}>
        <AppRoutes />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return { ...utils, user, qc };
}
