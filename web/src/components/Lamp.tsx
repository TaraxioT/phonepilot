import type { ReactNode } from "react";

/** ok, warn and danger are status; off is unknown or offline; working is yellow, blinking in steps while something is in progress. */
export type LampState = "ok" | "warn" | "danger" | "off" | "working";

/**
 * Bench Lamp: a bordered square, a legend and an optional short value ("Board · online").
 * The legend is the element's own text, so `data-state` sits on the element that reads as the legend.
 */
export function Lamp({ state, children, value, title, className, role, label }: {
  state: LampState;
  children?: ReactNode;
  value?: ReactNode;
  title?: string;
  className?: string;
  role?: "status";
  /** aria-label, for a lamp used as a live region. */
  label?: string;
}) {
  return (
    <span className={className ? `lamp ${className}` : "lamp"} data-state={state} title={title} role={role} aria-label={label}>
      {children}
      {value !== undefined && value !== null && value !== "" ? <span className="lamp-value">{value}</span> : null}
    </span>
  );
}
