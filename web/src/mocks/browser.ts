// Dev-server mocking: MSW in the browser over the same handlers the tests use, the simulator on autoplay, and its
// control panel in a root of its own. Never part of a production build (main.tsx imports this only in DEV).
import { createElement } from "react";
import { createRoot } from "react-dom/client";
import { network } from "virtual:msw";
import { createMockDb, type Scenario } from "./db";
import { DevPanel } from "./DevPanel";
import { createMock } from "./handlers";
import { setUsbOpener } from "../serial";

const SCENARIO_KEY = "esp.sim.scenario";
const SCENARIOS: Scenario[] = ["first-run", "two-phones", "working"];

/** ?sim=<scenario> or the one picked in the panel (kept for this tab); "first-run" by default: the whole story. */
export function currentScenario(): Scenario {
  const fromUrl = new URLSearchParams(location.search).get("sim");
  if (fromUrl && SCENARIOS.includes(fromUrl as Scenario)) {
    try {
      sessionStorage.setItem(SCENARIO_KEY, fromUrl);
    } catch {
      // no storage: this load only
    }
    return fromUrl as Scenario;
  }
  try {
    const saved = sessionStorage.getItem(SCENARIO_KEY);
    if (saved && SCENARIOS.includes(saved as Scenario)) return saved as Scenario;
  } catch {
    // no storage: default
  }
  return "first-run";
}

export function switchScenario(s: Scenario) {
  try {
    sessionStorage.setItem(SCENARIO_KEY, s);
    // A new scenario is a new backend: the app's local read state and notes belong to the old one.
    for (const k of ["esp.opened", "esp.notes", "esp.lastPhone"]) localStorage.removeItem(k);
  } catch {
    // no storage: the URL parameter still works
  }
  const url = new URL(location.href);
  url.searchParams.delete("sim");
  url.pathname = "/";
  location.assign(url.toString());
}

export async function enableMocks() {
  const scenario = currentScenario();
  const mock = createMock(createMockDb(scenario), { autoplay: true });
  network.configure({ handlers: mock.handlers });
  await network.enable();
  // "Set up over USB" talks to the simulated Clicker (the dev panel picks which), not to a real port.
  setUsbOpener(mock.usb.opener);
  const el = document.createElement("div");
  el.id = "sim-root";
  document.body.appendChild(el);
  createRoot(el).render(createElement(DevPanel, { mock, scenario, onScenario: switchScenario }));
}
