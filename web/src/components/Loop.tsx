// The Loop on the computer (design/prototypes/1-the-loop.html, the iPhone app's LoopView). Each link of the loop is an
// arc: lit with the brand gradient when it works, grey dashes when it doesn't, marching dashes while it connects, red
// dashes when it broke. The gradient is whole only when the AI can use the phone. Cyan moves around it only while the
// AI acts. The mini ring stands in for the status dot (sidebar rows, the conversation header); the full ring leads the
// right panel.
import type { PhoneSummary } from "@phonepilot/contracts";
import { Monitor, Smartphone } from "lucide-react";
import { finishOnPhone, type Loop, loopMood, loopOf, loopRows, loopWord, stepHint } from "../phones";
import { Card, ClickerGlyph } from "./ui";

type Arc = { id: keyof Loop; from: [number, number]; to: [number, number]; stops: [string, string] };

/** Points on a circle of radius r around (c, c), 0° at the top, clockwise. */
function at(c: number, r: number, deg: number): [number, number] {
  const a = (deg * Math.PI) / 180;
  return [c + r * Math.sin(a), c - r * Math.cos(a)];
}

function arcs(c: number, r: number, gapDeg: number): Arc[] {
  const seg = (a: number, b: number) => [at(c, r, a + gapDeg), at(c, r, b - gapDeg)] as const;
  const [h0, h1] = seg(0, 120), [t0, t1] = seg(120, 240), [e0, e1] = seg(240, 360);
  return [
    { id: "hands", from: h0, to: h1, stops: ["var(--brand-start)", "var(--brand-end)"] },
    { id: "touch", from: t0, to: t1, stops: ["var(--brand-end)", "var(--brand-mid)"] },
    { id: "eyes", from: e0, to: e1, stops: ["var(--brand-mid)", "var(--brand-start)"] },
  ];
}

const arcPath = (a: Arc, r: number) => `M${a.from[0].toFixed(2)} ${a.from[1].toFixed(2)} A${r} ${r} 0 0 1 ${a.to[0].toFixed(2)} ${a.to[1].toFixed(2)}`;

function Arcs({ loop, size, r, band, gap, idPrefix }: { loop: Loop; size: number; r: number; band: number; gap: number; idPrefix: string }) {
  const c = size / 2;
  return (
    <>
      <defs>
        {arcs(c, r, gap).map((a) => (
          <linearGradient key={a.id} id={`${idPrefix}-${a.id}`} gradientUnits="userSpaceOnUse" x1={a.from[0]} y1={a.from[1]} x2={a.to[0]} y2={a.to[1]}>
            <stop offset="0" stopColor={a.stops[0]} /><stop offset="1" stopColor={a.stops[1]} />
          </linearGradient>
        ))}
      </defs>
      <circle cx={c} cy={c} r={r} className="loop-track" strokeWidth={band} />
      {arcs(c, r, gap).map((a) => (
        <path key={a.id} d={arcPath(a, r)} className="loop-arc" data-link={a.id} data-state={loop[a.id]}
          stroke={loop[a.id] === "on" ? `url(#${idPrefix}-${a.id})` : undefined} strokeWidth={loop[a.id] === "on" ? band : undefined} />
      ))}
    </>
  );
}

/** The small ring that stands in for the status dot. Decorative: the words next to it carry the state. */
export function LoopMini({ phone, size = 22, className }: { phone: PhoneSummary; size?: number; className?: string }) {
  const mood = loopMood(phone);
  return (
    <span className={["loop-mini", className].filter(Boolean).join(" ")} data-mood={mood} style={{ width: size, height: size }} aria-hidden>
      <svg viewBox="0 0 24 24" width={size} height={size}>
        <Arcs loop={loopOf(phone)} size={24} r={8.5} band={3.4} gap={9} idPrefix={`lm-${phone.id}`} />
      </svg>
      {mood === "working" ? <i className="loop-mini-orbit" /> : null}
    </span>
  );
}

const RING = 240;
const R = 86;
// The taps' trip: computer → Keyboard → phone; the frames' trip: phone → computer (CSS offset-path, px in the ring box).
const TAP_PATH = (() => { const [x1, y1] = at(RING / 2, R, 0), [x2, y2] = at(RING / 2, R, 120), [x3, y3] = at(RING / 2, R, 240);
  return `path("M${x1} ${y1} A${R} ${R} 0 0 1 ${x2.toFixed(1)} ${y2.toFixed(1)} A${R} ${R} 0 0 1 ${x3.toFixed(1)} ${y3.toFixed(1)}")`; })();
const FRAME_PATH = (() => { const [x1, y1] = at(RING / 2, R, 240), [x2, y2] = at(RING / 2, R, 360);
  return `path("M${x1.toFixed(1)} ${y1.toFixed(1)} A${R} ${R} 0 0 1 ${x2.toFixed(1)} ${y2.toFixed(1)}")`; })();

/** The full ring: the three parts as tiles, the arcs between them, the centre word, the AI's traffic while it works. */
export function LoopRing({ phone }: { phone: PhoneSummary }) {
  const loop = loopOf(phone);
  const mood = loopMood(phone);
  const node = (deg: number) => { const [x, y] = at(RING / 2, R, deg); return { left: x, top: y }; };
  const keyboardLive = loop.hands === "on" || loop.touch === "on";
  return (
    <div className="loop-ring" data-mood={mood} style={{ width: RING, height: RING }}>
      <svg viewBox={`0 0 ${RING} ${RING}`} width={RING} height={RING} aria-hidden>
        <circle cx={RING / 2} cy={RING / 2} r={R + 10} className="loop-edge" />
        <circle cx={RING / 2} cy={RING / 2} r={R - 10} className="loop-edge" />
        <Arcs loop={loop} size={RING} r={R} band={16} gap={2} idPrefix={`lr-${phone.id}`} />
      </svg>
      {mood === "working" ? (
        <span className="loop-traffic" aria-hidden>
          {[0, 1, 2, 3].map((i) => <i key={`t${i}`} className="loop-tap" style={{ offsetPath: TAP_PATH, animationDelay: `${-i * 0.6}s` }} />)}
          {[0, 1, 2, 3].map((i) => <i key={`f${i}`} className="loop-frame" style={{ offsetPath: FRAME_PATH, animationDelay: `${-i * 0.4}s` }} />)}
        </span>
      ) : null}
      <span className="loop-center" aria-hidden>
        <b className="loop-word">{loopWord(phone)}</b>
      </span>
      <span className="loop-node" data-part="computer" data-live={mood !== "offline" || undefined} style={node(0)} aria-hidden>
        <Monitor size={22} strokeWidth={2.4} /><small>This computer</small>
      </span>
      <span className="loop-node" data-part="keyboard" data-live={keyboardLive || undefined} style={node(120)} aria-hidden>
        <ClickerGlyph state={loop.touch === "on" ? "attached" : "base"} size={22} /><small>Keyboard</small>
      </span>
      <span className="loop-node" data-part="phone" data-live="true" data-tapping={mood === "working" || undefined} style={node(240)} aria-hidden>
        <Smartphone size={22} strokeWidth={2.4} /><small>{phone.platform === "ios" ? "iPhone" : "Phone"}</small>
      </span>
    </div>
  );
}

/** The one thing to do next, in the colour of the part it fixes (null when there's nothing to do). */
function nextStep(phone: PhoneSummary): { tone: "screen" | "keyboard" | "broken"; text: string } | null {
  const loop = loopOf(phone);
  const mood = loopMood(phone);
  if (mood === "working" || mood === "waking" || mood === "ready") return null;
  if (loop.hands === "broken") return { tone: "broken", text: "The Phonepilot Keyboard is offline. Check that it is plugged in and on Wi-Fi." };
  if (mood === "offline") return null;
  if (loop.eyes !== "on") return { tone: "screen", text: stepHint("screen", phone.platform) };
  if (phone.clicker.state === "pending") return { tone: "keyboard", text: finishOnPhone(phone.platform) };
  if (phone.clicker.state === "none") return { tone: "keyboard", text: "Attach a Phonepilot Keyboard below so the AI can tap and type." };
  if (phone.clicker.state === "elsewhere") return { tone: "keyboard", text: "Its Keyboard is on another phone. Use it here, below." };
  if (loop.touch !== "on") return { tone: "keyboard", text: phone.platform === "ios" ? "Open Phonepilot on the iPhone and turn on AssistiveTouch." : `Open Phonepilot on ${phone.name}.` };
  return null;
}

/** "Can the AI use it?": the ring, the three links in words, and the next step. */
export function LoopCard({ phone }: { phone: PhoneSummary }) {
  const next = nextStep(phone);
  const mood = loopMood(phone);
  const summary = mood === "ready" ? "Yes. Ask it anything." : mood === "working" ? "It's using it now." : mood === "waking" ? "Your computer is waking it."
    : mood === "offline" ? "Not right now: the phone isn't sharing its screen." : mood === "broken" ? "No: a link broke." : "Not yet: close the loop.";
  return (
    <Card label="Can the AI use it?" className="loop-card" data-mood={mood}>
      <p className="loop-summary">{summary}</p>
      <div className="loop-ring-wrap"><LoopRing phone={phone} /></div>
      <ul className="loop-rows">
        {loopRows(phone).map((row) => (
          <li key={row.id} data-state={row.state} data-link={row.id}>
            <span className="loop-seg" aria-hidden />
            <span className="loop-row-title">{row.title}</span>
            <span className="loop-row-status">{row.status}</span>
          </li>
        ))}
      </ul>
      {next ? <p className="loop-next" data-tone={next.tone}>{next.text}</p> : null}
    </Card>
  );
}
