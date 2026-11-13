import { useRunner } from "../api";
import { Led } from "./StatusBadge";

/** The local agent runner (on the user's Mac). Quiet until the first answer; offline explains what to do. */
export function RunnerStatus() {
  const { data } = useRunner();
  if (!data) return null;
  if (data.online) {
    return <p className="runner" aria-label="Agent runner"><Led state="online">Agent runner: online{data.host ? ` on ${data.host}` : ""}</Led></p>;
  }
  return (
    <p className="runner ask-note warn-text" aria-label="Agent runner">
      <Led state="offline">Agent runner: offline.</Led> Start it on your Mac to run the agent. Recipe replays still work.
    </p>
  );
}
