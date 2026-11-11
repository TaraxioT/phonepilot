import type { RigStatus } from "@esp-auto/contracts";

export type LedState = "online" | "offline" | "warn" | "busy";

/** An indicator lamp with a silkscreened legend. `data-state` carries the state for styling and tests. */
export function Led({ state, children, title }: { state: LedState; children: React.ReactNode; title?: string }) {
  return (
    <span className="led" data-state={state} title={title}>
      {children}
    </span>
  );
}

export type RigPhase = "offline" | "paused" | "running" | "idle";

export function rigPhase(s: RigStatus): RigPhase {
  if (s.paused) return "paused";
  if (s.activeRunId) return "running";
  if (!s.bridge.online || !s.phone.online) return "offline";
  return "idle";
}

export const PHASE_LABEL: Record<RigPhase, string> = { offline: "Not ready", paused: "Paused", running: "Running", idle: "Ready" };

/** Bridge, Bluetooth and phone lamps for one rig. */
export function StatusBadge({ status }: { status: RigStatus }) {
  const { bridge, phone } = status;
  return (
    <span className="leds">
      <Led state={bridge.online ? "online" : "offline"} title={bridge.fw ? `Firmware ${bridge.fw}` : undefined}>Bridge</Led>
      <Led state={!bridge.online ? "offline" : bridge.bleConnected ? "online" : "warn"}>Bluetooth</Led>
      <Led state={phone.online ? "online" : "offline"} title={phone.appVer ? `App ${phone.appVer}` : undefined}>Phone</Led>
    </span>
  );
}

export function PhaseTag({ status }: { status: RigStatus }) {
  const phase = rigPhase(status);
  return <span className="phase" data-phase={phase}>{PHASE_LABEL[phase]}</span>;
}
