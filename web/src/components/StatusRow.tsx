import type { ReactNode } from "react";
import { Lamp, type LampState } from "./Lamp";

export type StatusRowProps = {
  state: LampState;
  label: ReactNode;
  value?: ReactNode;
  /** A one-tap fix at the end of the row ("Resume", "Fix"). */
  action?: ReactNode;
  /** One line under the row: what is happening, or what to do. */
  hint?: ReactNode;
  title?: string;
};

/** Console StatusRow: Lamp + label + value + an optional trailing one-tap fix. Renders an `<li>`; put it in a list. */
export function StatusRow({ state, label, value, action, hint, title }: StatusRowProps) {
  return (
    <li className="status-row" data-state={state}>
      <Lamp state={state} title={title}>{label}</Lamp>
      {value !== undefined ? <span className="status-value">{value}</span> : <span />}
      {action ? <span className="status-action">{action}</span> : null}
      {hint ? <span className="status-hint">{hint}</span> : null}
    </li>
  );
}

/** A plain group of StatusRows. */
export function StatusList({ label, children }: { label?: string; children: ReactNode }) {
  return <ul className="status-list" aria-label={label}>{children}</ul>;
}
