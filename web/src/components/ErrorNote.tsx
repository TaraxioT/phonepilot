import { errorCode } from "../api";

const HINTS: Record<string, string> = {
  phone_offline: "The phone app isn't connected. Open it on the phone and start screen sharing.",
  bridge_offline: "The bridge isn't connected. Check that it's powered and on Wi-Fi.",
  runner_offline: "The agent runner isn't connected. Start it on your Mac to run the agent. Recipe replays still work.",
  paused: "This rig is paused. Resume it first.",
  busy: "Another run is using this rig. Wait for it to finish or stop it.",
  timeout: "The bridge didn't answer in time.",
  unauthorized: "Your session has expired. Reload the page to sign in again.",
  not_found: "It no longer exists.",
  not_implemented: "The server doesn't support this yet.",
  unsupported_on_platform: "This phone's platform doesn't support that.",
  bad_request: "The server rejected the request.",
  conflict: "It can't be done in this state.",
  bad_response: "The server sent a reply this page doesn't understand.",
  network_error: "Couldn't reach the server. Check your connection.",
  internal: "The server hit an error.",
};

/** Shows the ApiError code verbatim, plus what to do about it. */
export function ErrorNote({ error, action }: { error: unknown; action?: string }) {
  if (!error) return null;
  const code = errorCode(error);
  const detail = error instanceof Error && error.message !== code ? error.message.replace(`${code}: `, "") : undefined;
  return (
    <p role="alert" className="error-note">
      <code className="error-code">{code}</code>
      <span>
        {action ? `${action} failed. ` : ""}
        {HINTS[code] ?? "Something went wrong."}
        {detail && detail !== code ? <span className="error-detail"> ({detail})</span> : null}
      </span>
    </p>
  );
}
