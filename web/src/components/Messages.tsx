// Chat messages (system.md § Messages): your task, the AI's working bubble with live steps and screenshots, the
// answer, system messages and the typing indicator.
import type { Run } from "@phonepilot/contracts";
import { Hand } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useRun } from "../api";
import { formatWhen } from "../format";
import { ACTIVE_STATUSES, mergeRunEvents, useLiveEvents } from "../live";
import type { SystemNote } from "../prefs";
import { aiSteps, elapsed, type Shot, stepNumber, taskView } from "../timeline";
import { ImageBubble, ScreenFrame, ShotViewer } from "./Screen";
import { Button, ClickerGlyph, Stamp, StatusDot, TypingSquares } from "./ui";

/** Keys present when a list first rendered: those never animate; anything added later does (only live events move). */
export function useFirstSeen(keys: string[]) {
  const first = useRef<Set<string> | null>(null);
  if (first.current === null) first.current = new Set(keys);
  return (key: string) => !first.current!.has(key);
}

function useTick(active: boolean) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [active]);
  return now;
}

export function MyMessage({ text, at, state, error, onRetry, live }: {
  text: string; at: number; state: "sending" | "sent" | "failed"; error?: string; onRetry?: () => void; live?: boolean;
}) {
  return (
    <div className="msg-row mine" data-live={live ? "true" : undefined}>
      <div className="bubble bubble-mine" data-state={state}>
        <p className="bubble-text">{text}</p>
      </div>
      {state === "failed" ? (
        <p className="msg-failed" role="alert">
          Not sent. {error} {onRetry ? <Button kind="ghost" size="sm" onClick={onRetry}>Retry</Button> : null}
        </p>
      ) : (
        <span className="msg-time">{state === "sending" ? "Sending…" : formatWhen(at)}</span>
      )}
    </div>
  );
}

export function SystemMessage({ note, live }: { note: SystemNote; live?: boolean }) {
  return (
    <div className="msg-row system" data-live={live ? "true" : undefined}>
      <p className="system-msg">
        {note.glyph === "base" ? <Stamp state="done" /> : <ClickerGlyph state={note.glyph} size={16} />}
        <span>{note.text}</span>
        <span className="system-time">{formatWhen(note.at)}</span>
      </p>
    </div>
  );
}

export function TypingBubble() {
  return (
    <div className="msg-row ai">
      <div className="bubble bubble-ai typing-bubble" role="status" aria-label="The AI is working">
        <TypingSquares />
      </div>
    </div>
  );
}

const SHOW_LAST = 4;
const FOLD_OVER = 6;

/**
 * The AI's side of one task. While it runs: the working bubble, updated in place, with the latest screenshot under it.
 * When it ends: the stamp header ("DONE · 9 STEPS · 1:42"), steps folded, and the answer as its own bubble.
 */
export function TaskReply({ run, onTryAgain, live }: { run: Run; onTryAgain?: (prompt: string) => void; live?: boolean }) {
  const liveEvents = useLiveEvents(run.id);
  const [expanded, setExpanded] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const [viewer, setViewer] = useState<number | null>(null);
  const rowActive = ACTIVE_STATUSES.has(run.status);
  // Kept on once events have streamed: when the task ends, the stored events from before this page opened still count.
  const detail = useRun(rowActive || expanded || liveEvents.length > 0 ? run.id : null);
  const events = mergeRunEvents(detail.data?.events ?? [], liveEvents);
  const view = taskView(events);
  // The socket can deliver "done" before the run row is refetched: trust the event.
  const outcome = view.done?.outcome ?? (rowActive ? null : run.status);
  const working = outcome === null;
  const now = useTick(working);
  const seenSteps = useFirstSeen(view.steps.map((s) => String(s.seq)));
  const endedAt = run.endedAt ?? view.doneAt;
  const took = endedAt ? elapsed(endedAt - run.startedAt) : elapsed(now - run.startedAt);
  const summary = view.done?.summary ?? run.summary ?? "";
  const shots = view.shots;
  const openShot = (s: Shot) => setViewer(shots.indexOf(s));

  if (working && view.steps.length === 0 && !view.words && shots.length === 0) return <TypingBubble />;

  const steps = view.steps;
  const count = aiSteps(steps);
  const folded = !working && !expanded;
  const hidden = working && !showAll && steps.length > FOLD_OVER ? steps.length - SHOW_LAST : 0;
  const visible = folded ? [] : steps.slice(hidden);
  const stopped = outcome === "cancelled";
  const header = working
    ? { stamp: null, text: `Working · ${stepNumber(count + 1)}` }
    : outcome === "succeeded"
      ? { stamp: "done" as const, text: `Done${events.length ? ` · ${count} ${count === 1 ? "step" : "steps"}` : ""} · ${took}` }
      : stopped
        ? { stamp: "skipped" as const, text: "Stopped by you" }
        : { stamp: "failed" as const, text: "Stopped" };
  const latest = working ? shots.at(-1) : undefined;

  return (
    <>
      <div className="msg-row ai" data-live={live ? "true" : undefined}>
        <article className="bubble bubble-ai work-bubble" data-outcome={outcome ?? "working"} aria-label="The AI's steps">
          <header className="work-head">
            {header.stamp ? <Stamp state={header.stamp} animate={live} /> : <StatusDot state="working" />}
            <span className="work-title label" role="status" aria-live="polite">{header.text}</span>
            {working ? <span className="work-time mono">{took}</span> : (
              <Button kind="ghost" size="sm" className="work-toggle" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
                {expanded ? "Hide steps" : "Show steps"}
              </Button>
            )}
          </header>
          {hidden ? (
            <Button kind="ghost" size="sm" className="work-more" onClick={() => setShowAll(true)}>Show {hidden} earlier</Button>
          ) : null}
          {visible.length || working ? (
            <ol className="work-steps" aria-label="Steps">
              {visible.map((s) => (
                <li key={s.seq} className="work-step" data-state={s.state} data-by={s.by} data-live={seenSteps(String(s.seq)) ? "true" : undefined}>
                  {s.by ? <span className="you-glyph" aria-hidden><Hand size={14} /></span> : <Stamp state={s.state} animate={seenSteps(String(s.seq))} />}
                  <span className="work-step-text">
                    {s.text}
                    {s.error ? <span className="work-step-error">{s.error}</span> : null}
                  </span>
                  {s.shot ? (
                    <button type="button" className="thumb" onClick={() => openShot(s.shot!)} aria-label={`Open screenshot: ${s.shot.caption}`}>
                      <ScreenFrame frameKey={s.shot.frameKey} w={s.shot.w} h={s.shot.h} alt="" />
                    </button>
                  ) : null}
                </li>
              ))}
              {working ? (
                <li className="work-step current" data-state="current">
                  {/* Re-keyed on every step, so the working stamp flashes once per tap or keystroke (stepCurrent). */}
                  <Stamp key={count} state="current" flash={count > 0} />
                  <span className="work-step-text">{view.words ?? "Looking at the screen"}…</span>
                </li>
              ) : null}
            </ol>
          ) : null}
        </article>
      </div>
      {latest ? (
        <div className="msg-row ai">
          <ImageBubble shot={latest} onOpen={() => openShot(latest)} />
        </div>
      ) : null}
      {outcome === "succeeded" && summary ? (
        <div className="msg-row ai" data-live={live ? "true" : undefined}>
          <div className="bubble bubble-ai answer" role="status" aria-label="Answer">
            <p className="bubble-text">{summary}</p>
          </div>
          {endedAt ? <span className="msg-time">{formatWhen(endedAt)}</span> : null}
        </div>
      ) : null}
      {outcome === "failed" ? (
        <div className="msg-row ai" data-live={live ? "true" : undefined}>
          <div className="bubble bubble-ai answer failed" role="status" aria-label="Answer">
            <p className="bubble-text">{summary || "The AI couldn't finish this task."}</p>
            {onTryAgain && run.prompt ? <Button kind="secondary" size="sm" onClick={() => onTryAgain(run.prompt!)}>Try again</Button> : null}
          </div>
        </div>
      ) : null}
      {viewer !== null && shots[viewer] ? <ShotViewer shots={shots} index={viewer} onIndex={setViewer} onClose={() => setViewer(null)} /> : null}
    </>
  );
}
