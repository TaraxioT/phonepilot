// Desktop notifications when a task finishes while you're looking elsewhere. Permission is asked once, on the first
// task you send (a browser only shows the prompt after a user gesture), never on page load.
const supported = () => typeof window !== "undefined" && "Notification" in window;

export function notificationPermission(): NotificationPermission | "unsupported" {
  return supported() ? Notification.permission : "unsupported";
}

/** Asks for permission if it was never asked. Safe to call on every send. */
export async function askForNotifications(): Promise<NotificationPermission | "unsupported"> {
  if (!supported()) return "unsupported";
  if (Notification.permission !== "default") return Notification.permission;
  try {
    return await Notification.requestPermission();
  } catch {
    return Notification.permission;
  }
}

const shown = new Set<string>();

/** "Done on iQOO" / "Stopped on iQOO", with the answer. One per task. */
export function notifyDone(opts: { runId: string; phoneName: string; outcome: "succeeded" | "failed" | "cancelled"; summary: string;
  onClick: () => void }) {
  if (!supported() || Notification.permission !== "granted" || shown.has(opts.runId)) return;
  shown.add(opts.runId);
  const title = `${opts.outcome === "succeeded" ? "Done" : "Stopped"} on ${opts.phoneName}`;
  try {
    const n = new Notification(title, { body: opts.summary, tag: opts.runId });
    n.onclick = () => {
      window.focus();
      opts.onClick();
      n.close();
    };
  } catch {
    // Some browsers only allow notifications from a service worker; the conversation still shows the answer.
  }
}

/** Test helper. */
export function resetNotified() {
  shown.clear();
}
