// The simulator's control panel (dev server only): play each part of the story by hand, or let autoplay run it.
// Styled inline on purpose: it is not part of the product and ships in no build.
import { type CSSProperties, useEffect, useState } from "react";
import type { Scenario } from "./db";
import type { createMock } from "./handlers";

type Mock = ReturnType<typeof createMock>;

const box: CSSProperties = {
  position: "fixed", right: 12, bottom: 12, zIndex: 9999, width: 280, maxHeight: "70vh", overflow: "auto",
  background: "#111318", color: "#F1F3F8", border: "2px solid #F1F3F8", borderRadius: 12, boxShadow: "4px 4px 0 #2563EB",
  font: "500 13px/1.35 ui-monospace, monospace", padding: 12,
};
const btn: CSSProperties = {
  display: "block", width: "100%", textAlign: "left", margin: "4px 0", padding: "6px 8px", borderRadius: 6, cursor: "pointer",
  background: "#1C2849", color: "#F1F3F8", border: "1.5px solid #8AB4FF", font: "inherit",
};
const small: CSSProperties = { color: "#AAB2C3", margin: "8px 0 2px", textTransform: "uppercase", letterSpacing: "0.06em", fontSize: 11 };

export function DevPanel({ mock, scenario, onScenario }: { mock: Mock; scenario: Scenario; onScenario: (s: Scenario) => void }) {
  const { sim, db, usb } = mock;
  const [open, setOpen] = useState(() => {
    try {
      return sessionStorage.getItem("esp.sim.panel") === "open";
    } catch {
      return false;
    }
  });
  const [, setTick] = useState(0);
  useEffect(() => sim.subscribe(() => setTick((n) => n + 1)), [sim]);
  useEffect(() => {
    try {
      sessionStorage.setItem("esp.sim.panel", open ? "open" : "closed");
    } catch {
      // no storage
    }
  }, [open]);

  if (!open) {
    return <button type="button" style={{ ...box, width: "auto", cursor: "pointer" }} onClick={() => setOpen(true)}>Simulator ▸</button>;
  }
  const scan = sim.waitingToScan();
  const setup = sim.waitingForSetup();
  const bt = sim.waitingForBluetooth();
  const next = db.phones.length === 0 ? "Press Add phone."
    : scan.length ? "The phone scans the code next."
    : setup.length ? "The phone is finishing setup."
    : bt.length ? "Finish the Bluetooth step on the phone."
    : db.phones.every((p) => !p.clickerId) ? "Attach the Phonepilot Keyboard to the phone."
    : db.phones.length === 1 ? "Give the AI a task. Then add an iPhone."
    : "Try Use it here on the other phone.";

  return (
    <aside style={box} aria-label="Simulator">
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
        <strong>Simulator</strong>
        <button type="button" style={{ ...btn, width: "auto", display: "inline-block", margin: 0 }} onClick={() => setOpen(false)}>Hide</button>
      </div>
      <p style={{ margin: "6px 0" }}>{next}</p>
      <label style={{ display: "flex", gap: 6, alignItems: "center" }}>
        <input type="checkbox" checked={sim.autoplay} onChange={(e) => sim.setAutoplay(e.target.checked)} /> Autoplay (phones and AI act by themselves)
      </label>

      <p style={small}>Phone</p>
      {scan.map((p) => (
        <div key={p.id}>
          <button type="button" style={btn} onClick={() => sim.scan(p.id, "android")}>“{p.name}” scans as an Android</button>
          <button type="button" style={btn} onClick={() => sim.scan(p.id, "ios")}>“{p.name}” scans as an iPhone</button>
        </div>
      ))}
      {setup.map((p) => (
        <div key={p.id}>
          {!p.setup.screen ? <button type="button" style={btn} onClick={() => sim.allowScreen(p.id)}>{p.name}: let the AI see the screen</button> : null}
          {!p.setup.permissions ? <button type="button" style={btn} onClick={() => sim.allowPermissions(p.id)}>{p.name}: {p.platform === "ios" ? "AssistiveTouch on" : "notifications on"}</button> : null}
        </div>
      ))}
      {bt.map((p) => <button key={p.id} type="button" style={btn} onClick={() => sim.finishAttach(p.id)}>{p.name}: finish Bluetooth (tap Pair)</button>)}
      {db.phones.filter((p) => p.setup.linked).map((p) => (
        <button key={p.id} type="button" style={btn} onClick={() => sim.setPhoneOnline(p.id, !p.online)}>{p.name}: go {p.online ? "offline" : "online"}</button>
      ))}

      <p style={small}>Left at home (remote control)</p>
      {db.phones.filter((p) => p.setup.linked).map((p) => {
        const power = p.power ?? "on";
        const toggle = (k: "unreachable" | "wrongCode" | "teachFails") => {
          p[k] = !p[k];
          sim.changed();
        };
        return (
          <div key={`home-${p.id}`}>
            {(["on", "off", "locked"] as const).filter((x) => x !== power).map((x) => (
              <button key={x} type="button" style={btn} onClick={() => sim.setPower(p.id, x)}>
                {p.name}: {x === "off" ? "screen goes dark" : x === "locked" ? "show the lock screen" : "screen on, unlocked"}
              </button>
            ))}
            <button type="button" style={btn} onClick={() => toggle("unreachable")}>{p.name}: Wake {p.unreachable ? "can't reach it (fix)" : "reaches it (break)"}</button>
            <button type="button" style={btn} onClick={() => toggle("wrongCode")}>{p.name}: saved code {p.wrongCode ? "is wrong (fix)" : "works (make it wrong)"}</button>
            {p.platform === "ios" ? (
              <>
                <button type="button" style={btn} onClick={() => toggle("teachFails")}>{p.name}: Teach {p.teachFails ? "can't find the button (fix)" : "works (break)"}</button>
                {p.shareLearned ? <button type="button" style={btn} onClick={() => {
                  p.shareLearned = false;
                  mock.hubs.pushStatus(p.clickerId ?? `phone:${p.id}`);
                  sim.changed();
                }}>{p.name}: forget where Start Sharing is</button> : null}
              </>
            ) : null}
            {db.phones.some((x) => x.id === p.id && x.clickerId && db.hubs.get(x.clickerId)?.activeRunId && db.clickers.find((c) => c.id === x.clickerId)?.activePhoneId === x.id) ? (
              <button type="button" style={btn} onClick={() => sim.someoneTaps(p.id)}>{p.name}: someone taps from another window</button>
            ) : null}
          </div>
        );
      })}
      <button type="button" style={btn} onClick={() => {
        db.commandGapMs = db.commandGapMs ? 0 : 400;
        sim.changed();
      }}>Phonepilot Keyboard: {db.commandGapMs ? "refuses fast taps (429; fix)" : "takes every tap (refuse fast ones)"}</button>

      <p style={small}>Phonepilot Keyboard</p>
      {db.clickers.map((c) => (
        <button key={c.id} type="button" style={btn} onClick={() => sim.setClickerOnline(c.id, !c.online)}>{c.name}: go {c.online ? "offline" : "online"}</button>
      ))}
      {db.clickers.map((c) => (
        <button key={`fw-${c.id}`} type="button" style={btn} onClick={() => {
          c.fw = c.fw === "0.3.5" ? "0.3.0" : "0.3.5";
          mock.hubs.pushStatus(c.id);
          sim.changed();
        }}>{c.name}: version {c.fw} ({c.fw === "0.3.5" ? "keeps unlock codes; make it older" : "no unlock codes; update it"})</button>
      ))}
      <button type="button" style={btn} onClick={() => sim.addClicker()}>Set up a new Phonepilot Keyboard</button>

      <p style={small}>USB (Set up over USB)</p>
      {(["new", "known", "old", "blank"] as const).map((k) => (
        <button key={k} type="button" style={{ ...btn, borderColor: usb.plug === k ? "#2BD576" : "#8AB4FF" }} onClick={() => usb.setPlug(k)}>
          Plug in: {k === "new" ? "a brand-new Phonepilot Keyboard" : k === "known" ? "your Phonepilot Keyboard (offline, firmware 0.3.4: offers an update)" : k === "old" ? "a Keyboard on old firmware (no answer: install firmware)" : "an erased Keyboard (restarts in a loop: install firmware)"}
        </button>
      ))}
      {usb.current ? <button type="button" style={btn} onClick={() => usb.unplug()}>Pull the USB cable</button> : null}
      <button type="button" style={{ ...btn, borderColor: usb.failNextInstall ? "#2BD576" : "#8AB4FF" }} onClick={() => {
        usb.failNextInstall = !usb.failNextInstall;
        sim.changed();
      }}>Next firmware install: {usb.failNextInstall ? "fails (make it work)" : "works (make it fail)"}</button>
      {usb.installed ? <p style={{ margin: "4px 0", color: "#AAB2C3" }}>Installed on the plugged-in Keyboard: firmware {usb.installed}.</p> : null}
      <p style={{ margin: "4px 0", color: "#AAB2C3" }}>Wi-Fi: any password of 8+ characters works, except “wrongpassword”.</p>

      <p style={small}>AI</p>
      <button type="button" style={btn} onClick={() => {
        db.runner.online = !db.runner.online;
        sim.changed();
      }}>AI on the Mac: {db.runner.online ? "running (stop it)" : "stopped (start it)"}</button>

      <p style={small}>Connection</p>
      <button type="button" style={btn} onClick={() => sim.dropSockets(4005)}>Move the sockets (close 4005)</button>
      <button type="button" style={btn} onClick={() => sim.dropSockets(1001)}>Drop the sockets (close 1001)</button>

      <p style={small}>Start over</p>
      {(["first-run", "two-phones", "working"] as Scenario[]).map((s) => (
        <button key={s} type="button" style={{ ...btn, borderColor: s === scenario ? "#2BD576" : "#8AB4FF" }} onClick={() => onScenario(s)}>
          {s === "first-run" ? "First run (no phones)" : s === "two-phones" ? "Two phones, one Phonepilot Keyboard" : "A task running"}
        </button>
      ))}
    </aside>
  );
}
