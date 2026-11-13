import { useEffect, useRef, useState } from "react";

const ARMED_MS = 6000;

/**
 * Console GuardedButton: danger, two taps. The first press lifts the cover; the live button appears to its left and
 * "Cancel" takes the cover's place, so a double click lands on Cancel, never on the action. The cover drops again
 * after 6 s, on Escape, or once the action goes through. Used only for Stop.
 */
export function GuardedButton({ onConfirm, pending, legend, coverLabel, confirmLabel, confirmText, pendingText }: {
  onConfirm: () => void;
  pending: boolean;
  /** Visible text on the cover, e.g. "Stop". */
  legend: string;
  /** Accessible name of the cover, e.g. "Lift cover to stop". */
  coverLabel: string;
  /** Accessible name of the live button, e.g. "Stop rig". */
  confirmLabel: string;
  confirmText: string;
  pendingText: string;
}) {
  const [armed, setArmed] = useState(false);
  const liveRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!armed) return;
    liveRef.current?.focus();
    const t = setTimeout(() => setArmed(false), ARMED_MS);
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setArmed(false);
    window.addEventListener("keydown", onKey);
    return () => {
      clearTimeout(t);
      window.removeEventListener("keydown", onKey);
    };
  }, [armed]);

  return (
    <div className="guard" data-armed={armed}>
      {armed ? (
        <>
          <button ref={liveRef} type="button" className="guard-live" aria-label={confirmLabel} disabled={pending}
            onClick={() => { onConfirm(); setArmed(false); }}>
            {confirmText}
          </button>
          <button type="button" className="guard-cancel" onClick={() => setArmed(false)}>Cancel</button>
        </>
      ) : (
        <button type="button" className="guard-cover" aria-label={coverLabel} disabled={pending} onClick={() => setArmed(true)}>
          <span className="guard-legend">{pending ? pendingText : legend}</span>
          <span className="guard-hint">Tap twice</span>
        </button>
      )}
    </div>
  );
}
