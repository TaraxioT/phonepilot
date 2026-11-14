// Every failure in plain words: what happened and what to do. Never a code, never a system word.
import { ApiRequestError, errorCode } from "./api";

const TEXT: Record<string, string> = {
  needs_clicker: "Attach a Clicker so the AI can work on this phone.",
  phone_offline: "The phone isn't connected. Open PhoneBridge on it.",
  bridge_offline: "The Clicker is offline. Check that it is plugged in and on Wi-Fi, then try again.",
  runner_offline: "The AI isn't running on your computer. Start esp-auto's AI on your Mac, then try again.",
  paused: "The AI was stopped on this phone. Send the task again to carry on.",
  busy: "The AI is busy with another task on this Clicker. Wait for it to finish, or stop it.",
  timeout: "The Clicker didn't answer in time. Try again.",
  unauthorized: "You were signed out. Reload the page to sign in again.",
  not_found: "It isn't there any more.",
  not_implemented: "This isn't available yet.",
  unsupported_on_platform: "This phone can't do that.",
  bad_request: "That didn't look right. Check it and try again.",
  bad_response: "esp-auto sent a reply this page doesn't understand. Reload the page.",
  network_error: "Couldn't reach esp-auto. Check your connection.",
  internal: "esp-auto hit a problem. Try again.",
};

/** Server details that are already written for people (the cloud's 409 conflict and busy texts) are shown as they are. */
const PLAIN_DETAIL = new Set(["conflict", "busy", "needs_clicker"]);

export function errorText(e: unknown): string {
  const code = errorCode(e);
  if (e instanceof ApiRequestError && e.detail && PLAIN_DETAIL.has(code)) return e.detail;
  return TEXT[code] ?? "Something went wrong. Try again.";
}

export const isNeedsClicker = (e: unknown) => errorCode(e) === "needs_clicker";
