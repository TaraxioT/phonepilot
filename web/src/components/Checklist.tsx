import type { ReactNode } from "react";
import type { LampState } from "./Lamp";
import { StatusRow } from "./StatusRow";

export type ChecklistItem = {
  id: string;
  label: ReactNode;
  state: LampState;
  value?: ReactNode;
  /** Shown inline only while this is the current step. */
  action?: ReactNode;
  hint?: ReactNode;
};

/**
 * Console Checklist: StatusRows that tick themselves (`ok`) as each step completes. The current step is the first one
 * that isn't ok; only it shows its action and hint. No pages per step, no Back/Continue.
 */
export function Checklist({ label, items }: { label: string; items: ChecklistItem[] }) {
  const current = items.findIndex((i) => i.state !== "ok");
  return (
    <ol className="status-list checklist" aria-label={label}>
      {items.map((item, i) => (
        <StatusRow key={item.id} state={item.state} label={item.label} value={item.value}
          action={i === current ? item.action : undefined} hint={i === current ? item.hint : undefined} />
      ))}
    </ol>
  );
}
