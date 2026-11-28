// The live screen you use: frames from …/live-frame, your clicks, holds, drags, scrolls and keys sent to the phone
// through its Clicker, the phone's buttons, waking and unlocking it, and what you and the AI do drawn on it as it
// happens. The side panel shows it small; the large view (routes/ControlView.tsx) shows the same component big. Both
// share one frame loop per phone (liveFrames.ts). The rules (thresholds, keys, Esc) live in control.ts.
import { type DeviceCommand, type PhoneSummary, SYSTEM_KEYS, type SystemAction } from "@phonepilot/contracts";
import { ArrowLeft, House, Layers, Lock, LockOpen, Maximize2, Search, Sun, Volume1, Volume2 } from "lucide-react";
import { type ClipboardEvent, type KeyboardEvent, type PointerEvent, type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { api, ApiRequestError, errorCode, useLock, useUnlock, useWake } from "../api";
import { type Box, commandKey, contentBox, gestureCommand, keyCommand, type LiveMark, markOf, pasteChunks, type Press, toNorm,
  TypeBatcher, WHEEL_SETTLE_MS, wheelCommand } from "../control";
import { ackText, errorText, sentenceText } from "../errors";
import { useLiveEvents } from "../live";
import { type LiveState, notSharing, takePick, useLiveFrames, usePicking } from "../liveFrames";
import { bringUpWords, clockTime } from "../phones";
import { screenAspect } from "./Screen";
import { Button, StatusDot } from "./ui";

/** How long a mark stays on the live screen (it fades over the last 1.2 s, motion.duration.blink). */
export const MARK_MS = 1_600;
/** A command of yours the hub echoes back (user_action, command) within this long isn't drawn twice. */
const ECHO_MS = 8_000;
/** 429 busy (too fast): tried again this many times, this far apart. */
const BUSY_RETRIES = 2;
const BUSY_RETRY_MS = 300;

// ── Your own recent commands, so their echoes from the hub aren't drawn as somebody else's ──────────────────────────
const mine: Array<{ phoneId: string; key: string; at: number }> = [];
function noteMine(phoneId: string, cmd: DeviceCommand) {
  const now = Date.now();
  while (mine.length && now - mine[0]!.at > ECHO_MS) mine.shift();
  mine.push({ phoneId, key: commandKey(cmd), at: now });
}
function wasMine(phoneId: string, cmd: DeviceCommand) {
  const key = commandKey(cmd);
  const now = Date.now();
  return mine.some((m) => m.phoneId === phoneId && m.key === key && now - m.at <= ECHO_MS);
}

// ── What covers the screen ─────────────────────────────────────────────────────────────────────────────────────────
export type Overlay =
  | { kind: "bringing"; text: string }
  | { kind: "offline" }
  | { kind: "asleep" }
  | { kind: "locked" }
  | { kind: "not_sharing" }
  | { kind: "no_picture" };

/** The one thing in the way of using the screen, if any (pure; test/remote.test.tsx). */
export function overlayOf(phone: PhoneSummary, live: LiveState, waking: boolean): Overlay | null {
  if (phone.bringUp) return { kind: "bringing", text: bringUpWords(phone.bringUp.step, phone.name) };
  if (waking) return { kind: "bringing", text: bringUpWords("waking", phone.name) };
  if (!phone.online) return { kind: "offline" };
  if (phone.screen === "off") return { kind: "asleep" };
  if (phone.screen === "locked") return { kind: "locked" };
  if (notSharing(live)) return { kind: "not_sharing" };
  if (live.failing && !live.frame) return { kind: "no_picture" };
  return null;
}

/** Whether the phone needs a bring-up before it can be used (the large view wakes it once by itself). */
export const needsWake = (p: PhoneSummary) => !p.bringUp && (!p.online || p.screen === "off" || p.screen === "locked");

const SYSTEM_BUTTONS: Array<{ action: SystemAction; label: string; icon: ReactNode }> = [
  { action: "back", label: "Back", icon: <ArrowLeft size={18} /> },
  { action: "home", label: "Home", icon: <House size={18} /> },
  { action: "app_switcher", label: "Recent apps", icon: <Layers size={18} /> },
  { action: "search", label: "Search", icon: <Search size={18} /> },
  { action: "volume_down", label: "Volume down", icon: <Volume1 size={18} /> },
  { action: "volume_up", label: "Volume up", icon: <Volume2 size={18} /> },
];

/** Why the person can't use this phone from here (its Clicker isn't serving it), or null. */
function clickerBlock(phone: PhoneSummary): string | null {
  switch (phone.clicker.state) {
    case "here": return null;
    case "none": return `Attach a Phonepilot Keyboard to use ${phone.name} from here.`;
    case "pending": return `Finish attaching the Phonepilot Keyboard to use ${phone.name} from here.`;
    case "elsewhere": return `The Phonepilot Keyboard is on ${phone.clicker.onPhone?.name ?? "another phone"}. Choose Use it here to use ${phone.name} from here.`;
  }
}

const NOTE_ASCII = "The Phonepilot Keyboard types plain letters, numbers and symbols.";

export function RemoteScreen({ phone, large, onExpand, autoWake }: {
  phone: PhoneSummary;
  /** The large view: the buttons carry their words, the screen is as big as the window allows. */
  large?: boolean;
  /** The panel's "Take control" (opens the large view). */
  onExpand?: () => void;
  /** Wake the phone once by itself when it isn't ready (the large view). */
  autoWake?: boolean;
}) {
  const block = clickerBlock(phone);
  const canDrive = block === null;
  const visibleOnline = phone.online;
  const { state: live, loop } = useLiveFrames(phone.id, visibleOnline, !!phone.activeRunId);
  const wake = useWake(phone.id);
  const unlock = useUnlock(phone.id);
  const lock = useLock(phone.id);
  const picking = usePicking(phone.id);
  const [marks, setMarks] = useState<LiveMark[]>([]);
  const [drag, setDrag] = useState<{ x: number; y: number; x2: number; y2: number } | null>(null);
  const [focused, setFocused] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [asciiNote, setAsciiNote] = useState(false);
  const surface = useRef<HTMLDivElement>(null);
  const img = useRef<HTMLImageElement>(null);
  const markId = useRef(0);
  const timers = useRef(new Set<ReturnType<typeof setTimeout>>());
  const chain = useRef<Promise<unknown>>(Promise.resolve());
  const press = useRef<{ down: Press; id: number } | null>(null);
  const phoneRef = useRef(phone);
  phoneRef.current = phone;

  useEffect(() => () => {
    for (const t of timers.current) clearTimeout(t);
  }, []);

  const addMark = useCallback((cmd: DeviceCommand, who: "you" | "ai") => {
    const m = markOf(cmd, who, ++markId.current);
    if (!m) return;
    setMarks((list) => [...list.slice(-7), m]);
    const t = setTimeout(() => {
      timers.current.delete(t);
      setMarks((list) => list.filter((x) => x.id !== m.id));
    }, MARK_MS);
    timers.current.add(t);
  }, []);

  /** Sends one command after the ones before it (order matters: text, then Enter). */
  const send = useCallback((cmd: DeviceCommand) => {
    const p = phoneRef.current;
    noteMine(p.id, cmd);
    addMark(cmd, "you");
    loop.input();
    const attempt = async (n: number): Promise<void> => {
      try {
        const ack = await api.command(p.id, cmd);
        setError(ack.ok ? null : ackText(ack.err, p.name));
      } catch (e) {
        if (e instanceof ApiRequestError && e.status === 429 && n < BUSY_RETRIES) {
          await new Promise((r) => setTimeout(r, BUSY_RETRY_MS));
          return attempt(n + 1);
        }
        setError(errorCode(e) === "busy" ? "That was quicker than the Phonepilot Keyboard. Wait a moment, then try again." : errorText(e));
      } finally {
        loop.now();
      }
    };
    chain.current = chain.current.then(() => attempt(0));
  }, [addMark, loop]);

  const batcher = useRef<TypeBatcher | null>(null);
  if (!batcher.current) batcher.current = new TypeBatcher((cmd) => send(cmd));
  useEffect(() => () => batcher.current?.flush(), []);

  // What the AI (and you, in another window) do during a task, drawn as it happens. History isn't replayed.
  const events = useLiveEvents(phone.activeRunId);
  const seen = useRef<{ runId: string | null; seq: number }>({ runId: null, seq: Number.POSITIVE_INFINITY });
  useEffect(() => {
    const runId = phone.activeRunId;
    if (seen.current.runId !== runId) seen.current = { runId, seq: events.at(-1)?.seq ?? 0 };
    for (const e of events) {
      if (e.seq <= seen.current.seq) continue;
      seen.current.seq = e.seq;
      const ev = e.event;
      if (ev.type === "command" && !wasMine(phone.id, ev.cmd)) addMark(ev.cmd, "ai");
      if (ev.type === "user_action" && !wasMine(phone.id, ev.cmd)) addMark(ev.cmd, "you");
      if (ev.type === "command" || ev.type === "user_action" || ev.type === "action") loop.now();
    }
  }, [events, phone.activeRunId, phone.id, addMark, loop]);

  // The large view wakes a phone that isn't ready, once.
  const woke = useRef(false);
  useEffect(() => {
    if (!autoWake || woke.current || !canDrive || !needsWake(phone)) return;
    woke.current = true;
    wake.mutate({ unlock: true });
  }, [autoWake, canDrive, phone, wake]);

  // A finished wake or unlock: a fresh picture at once.
  useEffect(() => {
    if (wake.isSuccess || unlock.isSuccess || lock.isSuccess) loop.now();
  }, [wake.isSuccess, unlock.isSuccess, lock.isSuccess, loop]);

  const frame = live.frame;
  const overlay = overlayOf(phone, live, wake.isPending);
  const w = frame?.w ?? (phone.platform === "ios" ? 1206 : 1260);
  const h = frame?.h ?? (phone.platform === "ios" ? 2622 : 2800);
  // A lock screen stays usable (swipe up, type the code yourself): its overlay is a band, not a cover.
  const interactive = canDrive && !!frame && (!overlay || overlay.kind === "no_picture" || overlay.kind === "locked");

  /** The picture's own box on the page (letterboxing excluded). */
  const frameRef = useRef(frame);
  frameRef.current = frame;
  const box = (): Box | null => {
    const el = img.current;
    const f = frameRef.current;
    if (!el || !f) return null;
    const r = el.getBoundingClientRect();
    return contentBox({ left: r.left, top: r.top, width: r.width, height: r.height }, f.w, f.h);
  };

  // Wheel / trackpad: one gesture (events closer than WHEEL_SETTLE_MS) becomes one short swipe.
  const wheel = useRef<{ dx: number; dy: number; at: { x: number; y: number }; timer: ReturnType<typeof setTimeout> } | null>(null);
  const interactiveRef = useRef(interactive);
  interactiveRef.current = interactive;
  useEffect(() => {
    const el = surface.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (!interactiveRef.current) return;
      const b = box();
      const at = b ? toNorm(e.clientX, e.clientY, b) : null;
      if (!at && !wheel.current) return;
      e.preventDefault();
      const scale = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1;
      if (wheel.current) clearTimeout(wheel.current.timer);
      const cur = wheel.current ?? { dx: 0, dy: 0, at: at!, timer: undefined as unknown as ReturnType<typeof setTimeout> };
      cur.dx += e.deltaX * scale;
      cur.dy += e.deltaY * scale;
      cur.timer = setTimeout(() => {
        wheel.current = null;
        const cmd = wheelCommand(cur.dx, cur.dy, cur.at);
        if (cmd) send(cmd);
      }, WHEEL_SETTLE_MS);
      wheel.current = cur;
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => {
      el.removeEventListener("wheel", onWheel);
      if (wheel.current) clearTimeout(wheel.current.timer);
      wheel.current = null;
    };
  }, [send]); // box() reads refs only

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (!interactive || (e.pointerType === "mouse" && e.button !== 0)) return;
    const b = box();
    if (!b || !toNorm(e.clientX, e.clientY, b)) return;
    e.preventDefault();
    surface.current?.focus({ preventScroll: true });
    surface.current?.setPointerCapture?.(e.pointerId);
    press.current = { down: { x: e.clientX, y: e.clientY, t: Date.now() }, id: e.pointerId };
  };
  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const p = press.current;
    if (!p || p.id !== e.pointerId) return;
    const b = box();
    if (!b) return;
    if (Math.hypot(e.clientX - p.down.x, e.clientY - p.down.y) < 10) return setDrag(null);
    const a = toNorm(p.down.x, p.down.y, b, true)!;
    const z = toNorm(e.clientX, e.clientY, b, true)!;
    setDrag({ x: a.x, y: a.y, x2: z.x, y2: z.y });
  };
  const onPointerUp = (e: PointerEvent<HTMLDivElement>) => {
    const p = press.current;
    if (!p || p.id !== e.pointerId) return;
    press.current = null;
    setDrag(null);
    const b = box();
    if (!b) return;
    const cmd = gestureCommand(p.down, { x: e.clientX, y: e.clientY, t: Date.now() }, b);
    if (!cmd) return;
    const pick = cmd.op === "tap" ? takePick(phone.id) : null;
    if (pick && cmd.op === "tap") {
      addMark(cmd, "you");
      pick({ x: cmd.x, y: cmd.y });
      return;
    }
    batcher.current!.flush();
    send(cmd);
  };
  const onPointerCancel = () => {
    press.current = null;
    setDrag(null);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.target !== surface.current) return;
    const r = keyCommand(e);
    if (r.kind === "pass") return;
    e.preventDefault();
    e.stopPropagation();
    if (r.kind === "leave") {
      batcher.current!.flush();
      surface.current?.blur();
      return;
    }
    if (!canDrive) return;
    if (r.kind === "unsupported") return setAsciiNote(true);
    if (r.kind === "text") {
      loop.input();
      return batcher.current!.push(r.text);
    }
    batcher.current!.flush();
    send(r.cmd);
  };
  const onPaste = (e: ClipboardEvent<HTMLDivElement>) => {
    if (!canDrive) return;
    e.preventDefault();
    const { chunks, dropped } = pasteChunks(e.clipboardData.getData("text/plain") || e.clipboardData.getData("text"));
    if (dropped) setAsciiNote(true);
    batcher.current!.flush();
    for (const text of chunks) send({ op: "type", text, charDelayMs: 25 });
  };

  const system = SYSTEM_KEYS[phone.platform];
  const pressSystem = (action: SystemAction) => {
    batcher.current!.flush();
    for (const cmd of system[action] ?? []) send(cmd);
  };
  const actionError = wake.error ?? unlock.error ?? lock.error;
  const status = !phone.online
    ? { dot: "offline" as const, text: phone.lastSeen ? `Offline · seen ${clockTime(phone.lastSeen)}` : "Offline" }
    : !live.running ? { dot: "offline" as const, text: "Paused" } : { dot: "working" as const, text: "Live" };
  const doWake = () => wake.mutate({ unlock: true });

  const overlayBody = (() => {
    if (!overlay) return null;
    const wakeBtn = canDrive ? <Button kind="primary" size="sm" icon={<Sun size={16} />} onClick={doWake}>Wake</Button> : null;
    switch (overlay.kind) {
      case "bringing":
        return <p className="overlay-line" role="status"><span className="spinner" aria-hidden />{overlay.text}</p>;
      case "offline":
        return <><p className="overlay-line">{canDrive ? `${phone.name} isn't connected.` : "The phone isn't connected. Open Phonepilot on it."}</p>{wakeBtn}</>;
      case "asleep":
        return <><p className="overlay-line">{phone.name} is asleep.</p>{wakeBtn}</>;
      case "locked":
        if (phone.unlock.saved && canDrive) {
          return <><p className="overlay-line">{phone.name} is locked.</p>
            <Button kind="primary" size="sm" icon={<LockOpen size={16} />} busy={unlock.isPending} onClick={() => unlock.mutate()}>Unlock</Button></>;
        }
        if (!phone.unlock.supported) {
          return <><p className="overlay-line">{phone.name} is locked. Unlock it on the phone.</p>
            {phone.clicker.state === "here" ? <p className="overlay-sub">Update the Phonepilot Keyboard to 0.3.5 to unlock this phone by itself.</p> : null}</>;
        }
        return <><p className="overlay-line">{phone.name} is locked.</p>
          <p className="overlay-sub">Save its unlock code and the Phonepilot Keyboard can unlock it from here.{" "}
            <a href={`#unlock-code-${phone.id}`} onClick={(e) => {
              const input = document.getElementById(`unlock-code-${phone.id}`);
              if (!input) return;
              e.preventDefault();
              input.scrollIntoView?.({ block: "center" });
              input.focus();
            }}>Unlock code</a></p></>;
      case "not_sharing":
        return <><p className="overlay-line">{phone.platform === "ios" ? `Show screen to the AI on ${phone.name}.` : `Let the AI see the screen on ${phone.name}.`}</p>{wakeBtn}</>;
      case "no_picture":
        return <p className="overlay-line">The screen isn't coming through. Trying again…</p>;
    }
  })();

  const screen = (
    <div className="remote-wrap">
      <div ref={surface} className={["remote", large ? "remote-large" : "live-frame", phone.online ? "" : "dim"].join(" ")} style={screenAspect(w, h)}
        role="application" aria-roledescription="phone screen" aria-label={`${phone.name}'s screen`}
        tabIndex={canDrive ? 0 : -1} data-focused={focused ? "true" : undefined} data-picking={picking ? "true" : undefined}
        onFocus={(e) => setFocused(e.target === surface.current)} onBlur={(e) => {
          if (e.target !== surface.current) return;
          setFocused(false);
          batcher.current?.flush();
        }}
        onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerCancel}
        onContextMenu={(e) => e.preventDefault()} onKeyDown={onKeyDown} onPaste={onPaste}>
        {frame ? <img ref={img} className="remote-img" src={frame.url} alt="" draggable={false} data-ts={frame.ts} /> : null}
        <LiveMarks marks={marks} drag={drag} />
        {overlay ? <div className="remote-overlay" data-kind={overlay.kind}>{overlayBody}</div> : null}
      </div>
    </div>
  );

  const buttons = canDrive ? (
    <div className={large ? "phone-buttons large" : "phone-buttons"} role="group" aria-label={`${phone.name}'s buttons`}>
      {SYSTEM_BUTTONS.filter((b) => system[b.action]).map((b) => (
        <Button key={b.action} kind={large ? "secondary" : "icon"} size="sm" icon={b.icon} aria-label={b.label} title={b.label}
          onClick={() => pressSystem(b.action)}>{large ? b.label : undefined}</Button>
      ))}
      <Button kind={large ? "secondary" : "icon"} size="sm" icon={<Sun size={18} />} aria-label="Wake" title="Wake" busy={wake.isPending}
        onClick={doWake}>{large ? "Wake" : undefined}</Button>
      {phone.unlock.saved ? (
        <Button kind={large ? "secondary" : "icon"} size="sm" icon={<LockOpen size={18} />} aria-label="Unlock" title="Unlock" busy={unlock.isPending}
          onClick={() => unlock.mutate()}>{large ? "Unlock" : undefined}</Button>
      ) : null}
      {phone.unlock.supported ? (
        <Button kind={large ? "secondary" : "icon"} size="sm" icon={<Lock size={18} />} aria-label="Lock" title="Lock" busy={lock.isPending}
          onClick={() => lock.mutate()}>{large ? "Lock" : undefined}</Button>
      ) : null}
    </div>
  ) : null;

  const lines = (
    <div className="remote-lines">
      {block ? <p className="remote-line">{block}</p> : null}
      {canDrive && picking ? <p className="remote-line" data-tone="working" role="status">Click where Start Sharing is on the screen.</p> : null}
      {canDrive && !picking ? (
        <p className="remote-line" id={`remote-hint-${phone.id}`}>
          {focused ? `Typing goes to ${phone.name}. Esc gives your keyboard back.` : "Click, hold or drag to use the phone. Select the screen to type."}
        </p>
      ) : null}
      {canDrive && phone.activeRunId ? <p className="remote-line">The AI is told what you do.</p> : null}
      {asciiNote ? <p className="remote-line" role="status">{NOTE_ASCII}</p> : null}
      {error ? <p className="inline-error" role="alert">{error}</p> : null}
      {actionError ? <p className="inline-error" role="alert">{sentenceText(actionError)}</p> : null}
    </div>
  );

  if (large) {
    return (
      <div className="remote-layout">
        <div className="remote-main">{screen}</div>
        <div className="remote-side">
          <p className="live-status"><StatusDot state={status.dot} />{status.text}</p>
          {buttons}
          {lines}
        </div>
      </div>
    );
  }
  return (
    <section className="card live-card" aria-label="Live screen">
      <header className="card-head">
        <h2 className="label">Live screen</h2>
        <span className="live-status"><StatusDot state={status.dot} />{status.text}</span>
      </header>
      <div className="live-frame-wrap">{screen}</div>
      {buttons}
      {lines}
      {onExpand ? (
        <div className="card-actions">
          <Button kind="primary" size="sm" icon={<Maximize2 size={16} />} onClick={onExpand}>Take control</Button>
        </div>
      ) : null}
    </section>
  );
}

/** Your marks (accent) and the AI's (the tap-marker colour, tagged "AI"): ripples, swipe lines and short captions. */
function LiveMarks({ marks, drag }: { marks: LiveMark[]; drag: { x: number; y: number; x2: number; y2: number } | null }) {
  const captions = marks.filter((m) => m.kind === "caption");
  return (
    <span className="live-marks" aria-hidden>
      {drag ? (
        <svg className="live-swipe" viewBox="0 0 100 100" preserveAspectRatio="none" data-who="you" data-testid="live-drag">
          <line x1={drag.x * 100} y1={drag.y * 100} x2={drag.x2 * 100} y2={drag.y2 * 100} />
        </svg>
      ) : null}
      {marks.map((m) => m.kind === "caption" ? null : m.kind === "swipe" ? (
        <svg key={m.id} className="live-swipe" viewBox="0 0 100 100" preserveAspectRatio="none" data-who={m.who} data-testid="live-mark"
          data-kind="swipe" data-x={m.x} data-y={m.y}>
          <line x1={m.x * 100} y1={m.y * 100} x2={m.x2 * 100} y2={m.y2 * 100} />
          <circle cx={m.x2 * 100} cy={m.y2 * 100} r="1.2" />
        </svg>
      ) : (
        <span key={m.id} className="live-ripple" data-who={m.who} data-kind={m.kind} data-testid="live-mark" data-x={m.x} data-y={m.y}
          style={{ left: `${m.x * 100}%`, top: `${m.y * 100}%` }}>
          {m.who === "ai" ? <span className="live-tag">AI</span> : null}
        </span>
      ))}
      {captions.length ? (
        <span className="live-captions">
          {captions.slice(-2).map((m) => (
            <span key={m.id} className="live-caption" data-who={m.who} data-testid="live-mark" data-kind="caption">
              {m.who === "ai" ? <span className="live-tag">AI</span> : null}{m.kind === "caption" ? m.text : null}
            </span>
          ))}
        </span>
      ) : null}
    </span>
  );
}
