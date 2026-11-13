import { useRunner } from "../api";
import { StatusList, StatusRow } from "./StatusRow";

/** The local agent runner (on the user's Mac). Quiet until the first answer; offline explains what to do. */
export function RunnerStatus() {
  const { data } = useRunner();
  if (!data) return null;
  return (
    <div className="runner" aria-label="Agent runner">
      <StatusList>
        {data.online ? (
          <StatusRow state="ok" label="Agent runner" value={`Online${data.host ? ` on ${data.host}` : ""}`} />
        ) : (
          <StatusRow state="warn" label="Agent runner" value="Offline"
            hint="Start it on your Mac to run the agent. Routine replays still work." />
        )}
      </StatusList>
    </div>
  );
}
