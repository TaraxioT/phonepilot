import "@testing-library/jest-dom/vitest";
import { cleanup } from "@testing-library/react";
import { setupServer } from "msw/node";
import { afterAll, afterEach, beforeAll } from "vitest";
import { resetRigChannels } from "../src/ws";

/** One MSW server for the run; each test installs its own handlers (with a fresh db) via `mock()` in test/util.tsx. */
export const server = setupServer();

beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterEach(() => {
  cleanup();
  server.resetHandlers();
  resetRigChannels();
});
afterAll(() => server.close());
