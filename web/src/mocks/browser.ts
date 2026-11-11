// Dev-server mocking: MSW in the browser over the same handlers the tests use. Never part of a production build.
import { network } from "virtual:msw";
import frameUrl from "./frame.jpg?url";
import { createMockDb } from "./db";
import { createHandlers } from "./handlers";

export async function enableMocks() {
  network.configure({ handlers: createHandlers(createMockDb(), { frameImageUrl: frameUrl, live: true }) });
  await network.enable();
}
