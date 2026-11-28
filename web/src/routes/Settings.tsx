import { useState } from "react";
import { useRunner } from "../api";
import { useShell } from "../components/AppShell";
import { InstallButton } from "../components/InstallButton";
import { PageHead } from "../components/Page";
import { Button, Card, StatusDot } from "../components/ui";
import { askForNotifications, notificationPermission } from "../notify";
import { usbSupported } from "../serial";
import { setTheme, type Theme, useTheme } from "../prefs";

const THEMES: Array<{ value: Theme; label: string }> = [
  { value: "system", label: "System" },
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
];

export function Settings() {
  const theme = useTheme();
  const runner = useRunner();
  const [permission, setPermission] = useState(notificationPermission);
  const shell = useShell();
  return (
    <div className="page">
      <PageHead title="Settings" />
      <div className="page-body stack">
        <Card label="Theme">
          <div className="segmented" role="radiogroup" aria-label="Theme">
            {THEMES.map((t) => (
              <label key={t.value} className="segment" data-checked={theme === t.value ? "true" : undefined}>
                <input type="radio" name="theme" value={t.value} checked={theme === t.value} onChange={() => setTheme(t.value)} />
                {t.label}
              </label>
            ))}
          </div>
        </Card>
        <Card label="The AI">
          {runner.data ? (
            <p className="fact-line">
              <StatusDot state={runner.data.online ? "ready" : "offline"} />
              {runner.data.online ? `Ready on ${runner.data.host ?? "your Mac"}` : "Not running. Start the AI on your Mac to give tasks."}
            </p>
          ) : <p className="muted">Checking…</p>}
        </Card>
        <Card label="Notifications">
          {permission === "granted" ? <p>On. You hear when a task finishes while you're in another window.</p>
            : permission === "denied" ? <p>Blocked in this browser. Allow notifications for this site in the browser's settings.</p>
            : permission === "unsupported" ? <p>This browser can't show notifications.</p>
            : (
              <>
                <p>Get a notification when a task finishes while you're in another window.</p>
                <div className="card-actions">
                  <Button kind="secondary" size="sm" onClick={() => void askForNotifications().then(setPermission)}>Turn on notifications</Button>
                </div>
              </>
            )}
        </Card>
        <Card label="Phonepilot Keyboard">
          <p>Install or update the Phonepilot Keyboard's firmware over USB. Use it for a new or erased Keyboard, or one that keeps restarting. You don't need a phone for this.</p>
          {usbSupported() ? (
            <div className="card-actions"><Button kind="secondary" onClick={() => shell.firmware()}>Install or update firmware</Button></div>
          ) : (
            <p className="muted" role="note">Use Chrome or Edge on a computer to install firmware over USB.</p>
          )}
        </Card>
        <Card label="Desktop app">
          <p>Desktop app coming soon.</p>
          <div className="card-actions"><InstallButton /></div>
        </Card>
      </div>
    </div>
  );
}
