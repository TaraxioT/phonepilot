import type { RigStatus } from "@esp-auto/contracts";
import { Lamp, type LampState } from "./Lamp";
import { StatusRow } from "./StatusRow";

export type RigPhase = "offline" | "paused" | "running" | "idle";

export function rigPhase(s: RigStatus): RigPhase {
  if (s.paused) return "paused";
  if (s.activeRunId) return "running";
  if (!s.bridge.online || !s.phone.online) return "offline";
  return "idle";
}

export const PHASE_LABEL: Record<RigPhase, string> = { offline: "Not ready", paused: "Paused", running: "Running", idle: "Ready" };
export const PHASE_LAMP: Record<RigPhase, LampState> = { offline: "off", paused: "warn", running: "working", idle: "ok" };

const boardLamp = (s: RigStatus): LampState => (s.bridge.online ? "ok" : "off");
const bleLamp = (s: RigStatus): LampState => (!s.bridge.online ? "off" : s.bridge.bleConnected ? "ok" : "warn");
const phoneLamp = (s: RigStatus): LampState => (s.phone.online ? "ok" : "off");

/** Board, Bluetooth and phone lamps for one rig, in a row. */
export function StatusBadge({ status }: { status: RigStatus }) {
  const { bridge, phone } = status;
  return (
    <span className="lamps">
      <Lamp state={boardLamp(status)} title={bridge.fw ? `Firmware ${bridge.fw}` : undefined}>Board</Lamp>
      <Lamp state={bleLamp(status)}>Bluetooth</Lamp>
      <Lamp state={phoneLamp(status)} title={phone.appVer ? `App ${phone.appVer}` : undefined}>Phone</Lamp>
    </span>
  );
}

/** The same three as StatusRows with values, for the phone page. */
export function StatusRows({ status }: { status: RigStatus }) {
  const { bridge, phone } = status;
  return (
    <>
      <StatusRow state={boardLamp(status)} label="Board" value={bridge.online ? "Online" : "Offline"} />
      <StatusRow state={bleLamp(status)} label="Bluetooth"
        value={!bridge.online ? "—" : bridge.bleConnected ? "Paired" : "Not paired"} />
      <StatusRow state={phoneLamp(status)} label="Phone" value={phone.online ? "Online" : "Offline"} />
    </>
  );
}

export function PhaseTag({ status }: { status: RigStatus }) {
  const phase = rigPhase(status);
  return <Lamp state={PHASE_LAMP[phase]} className="phase">{PHASE_LABEL[phase]}</Lamp>;
}
