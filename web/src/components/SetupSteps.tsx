// The setup step list (design/system.md § Setup step list): Add phone's steps, and the Clicker's steps in Attach
// Clicker, where what the phone reported and what this computer did show as one list.
import type { PhoneSummary, SetupProgress, SetupStep } from "@phonepilot/contracts";
import { useRef } from "react";
import { stepHint, stepTitle } from "../phones";
import { Stamp, type StampState } from "./ui";

export function stepStates(records: SetupProgress | undefined, steps: SetupStep[]): Record<SetupStep, StampState> {
  const out = {} as Record<SetupStep, StampState>;
  let current = false;
  for (const s of steps) {
    const rec = records?.[s];
    if (rec?.state === "done") out[s] = "done";
    else if (rec?.state === "failed") out[s] = "failed";
    else if (rec?.state === "skipped") out[s] = "skipped";
    else if (!current) {
      out[s] = "current";
      current = true;
    } else out[s] = "pending";
  }
  return out;
}

export function SetupSteps({ phone, steps, records, hint, failedHint }: {
  phone: PhoneSummary | undefined;
  steps: SetupStep[];
  /** The records to show (default: the phone's own reports). */
  records?: SetupProgress;
  /** The line under a step that isn't done yet (default: what to do on the phone). */
  hint?: (step: SetupStep, state: StampState) => string | undefined;
  /** The line under a failed step with no detail of its own. */
  failedHint?: string;
}) {
  const recs = records ?? phone?.setup;
  const states = stepStates(recs, steps);
  const platform = phone?.platform ?? "android";
  const first = useRef<Record<string, StampState>>(states);
  return (
    <ol className="setup-steps" aria-label="Setup steps">
      {steps.map((s) => {
        const st = states[s];
        const rec = recs?.[s];
        const detail = st === "done" ? (s === "linked" && phone ? `Linked as ${phone.name}` : rec?.detail)
          : st === "failed" ? (rec?.detail ?? failedHint ?? "That didn't work. Try again on the phone.")
          : st === "skipped" ? "Not needed"
          : hint ? hint(s, st) : st === "current" ? stepHint(s, platform) : undefined;
        return (
          <li key={s} className="setup-step" data-state={st} aria-label={`${stepTitle(s, platform)}: ${st === "current" ? "waiting" : st}`}>
            <Stamp state={st} large animate={first.current[s] !== st && (st === "done" || st === "failed")} />
            <span className="setup-text">
              <span className="setup-title">{stepTitle(s, platform)}</span>
              {detail ? <span className="setup-detail">{detail}</span> : null}
            </span>
          </li>
        );
      })}
    </ol>
  );
}
