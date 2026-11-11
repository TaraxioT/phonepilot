import { useEffect, useRef, useState } from "react";

const ARMED_MS = 6000;

/**
 * The kill switch, under a cover. The first press lifts the cover; only then is the stop button live.
 * The cover drops again after a few seconds, on Escape, or after the stop goes through.
 */
export function GuardedStop({ onStop, pending }: { onStop: () => void; pending: boolean }) {
  const [armed, setArmed] = useState(false);
  const stopRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!armed) return;
    stopRef.current?.focus();
    const t = setTimeout(() => setArmed(false), ARMED_MS);
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setArmed(false);
    window.addEventListener("keydown", onKey);
    return () => {
      clearTimeout(t);
      window.removeEventListener("keydown", onKey);
    };
  }, [armed]);

  return (
    <div className="estop" data-armed={armed}>
      {armed ? (
        <>
          <button ref={stopRef} type="button" className="estop-button" aria-label="Stop rig" disabled={pending}
            onClick={() => { onStop(); setArmed(false); }}>
            <span className="estop-cap">Stop</span>
          </button>
          <button type="button" className="estop-close" onClick={() => setArmed(false)}>Close cover</button>
        </>
      ) : (
        <button type="button" className="estop-cover" aria-label="Lift cover to stop" disabled={pending} onClick={() => setArmed(true)}>
          <span className="estop-cover-legend">{pending ? "Stopping…" : "Kill switch"}</span>
          <span className="estop-cover-hint">Lift cover</span>
        </button>
      )}
    </div>
  );
}
