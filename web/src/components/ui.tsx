// Neo primitives (design/system.md § Primitives): buttons, the status dot, the stamp, badges, cards and the Clicker glyph.
import type { ButtonHTMLAttributes, ComponentPropsWithoutRef, ReactNode } from "react";
import { Link } from "react-router";
import type { DotState } from "../phones";

type Kind = "primary" | "secondary" | "danger" | "ghost" | "icon";
type Size = "sm" | "md" | "lg";

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & { kind?: Kind; size?: Size; icon?: ReactNode; busy?: boolean; to?: string; href?: string };

/** Primary (the one main action), secondary, danger (Stop, Remove), ghost (inline) or icon. `to` / `href` render a link. */
export function Button({ kind = "secondary", size = "md", icon, busy, to, href, className, children, type, disabled, ...rest }: ButtonProps) {
  const cls = ["btn", `btn-${kind}`, `btn-${size}`, className].filter(Boolean).join(" ");
  const inner = (
    <>
      {busy ? <span className="spinner" aria-hidden /> : icon ? <span className="btn-icon" aria-hidden>{icon}</span> : null}
      {children !== undefined ? <span className="btn-label">{children}</span> : null}
    </>
  );
  if (to) return <Link to={to} className={cls} aria-label={rest["aria-label"]} title={rest.title}>{inner}</Link>;
  if (href) return <a href={href} className={cls} aria-label={rest["aria-label"]}>{inner}</a>;
  return (
    <button type={type ?? "button"} className={cls} disabled={disabled} aria-busy={busy || undefined}
      {...rest} onClick={busy ? undefined : rest.onClick}>
      {inner}
    </button>
  );
}

/** The live status dot: the Clicker's light on screen. Decorative; the words next to it carry the state. */
export function StatusDot({ state, large, className }: { state: DotState; large?: boolean; className?: string }) {
  return <span className={["dot", large ? "dot-lg" : "", className].filter(Boolean).join(" ")} data-state={state} aria-hidden />;
}

export type StampState = "pending" | "current" | "done" | "failed" | "needs" | "skipped";
const STAMP_GLYPH: Record<StampState, ReactNode> = {
  pending: null,
  current: null,
  done: <path d="M5 10.5l3.2 3.2L15 7" />,
  failed: <path d="M6.5 6.5l7 7M13.5 6.5l-7 7" />,
  needs: <path d="M10 5.5v5.5M10 14.2v.3" />,
  skipped: <path d="M6.5 10h7" />,
};

/** The square that shows a step's state; done and failed land like the Clicker's stamp. */
export function Stamp({ state, large, animate, flash, label }: { state: StampState; large?: boolean; animate?: boolean; flash?: boolean; label?: string }) {
  return (
    <span className={`stamp${large ? " stamp-lg" : ""}${flash ? " flash" : ""}`} data-state={state} data-animate={animate ? "true" : undefined}
      role={label ? "img" : undefined} aria-label={label} aria-hidden={label ? undefined : true}>
      <svg viewBox="0 0 20 20" aria-hidden>{STAMP_GLYPH[state]}</svg>
    </span>
  );
}

export function UnreadBadge({ count }: { count: number }) {
  if (count <= 0) return null;
  return <span className="unread" aria-hidden>{count > 99 ? "99+" : count}</span>;
}

export function Card({ label, action, children, className, ...rest }: ComponentPropsWithoutRef<"section"> & { label?: ReactNode; action?: ReactNode }) {
  return (
    <section className={["card", className].filter(Boolean).join(" ")} {...rest}>
      {label || action ? (
        <header className="card-head">
          {label ? <h2 className="label">{label}</h2> : <span />}
          {action}
        </header>
      ) : null}
      {children}
    </section>
  );
}

export type ClickerGlyphState = "base" | "attached" | "elsewhere" | "none";

/** The Clicker glyph (design/icons/clicker*.svg), 24 grid, 2-unit round strokes, currentColor. Decorative. */
export function ClickerGlyph({ state = "base", size = 24, className }: { state?: ClickerGlyphState; size?: number; className?: string }) {
  return (
    <svg className={["clicker-glyph", className].filter(Boolean).join(" ")} data-state={state} width={size} height={size} viewBox="0 0 24 24"
      fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      {state === "base" ? (
        <>
          <path d="M10 4H18A2 2 0 0 1 20 6V14A2 2 0 0 1 18 16H10A2 2 0 0 1 8 14V6A2 2 0 0 1 10 4Z" />
          <path d="M4 7.5H8M4 12.5H8M11 16V19.5M14 16V19.5M17 16V19.5" />
          <rect x="11.5" y="7.5" width="5" height="5" rx="1" />
        </>
      ) : state === "attached" ? (
        <>
          <path d="M12 7H8A2 2 0 0 0 6 9V17A2 2 0 0 0 8 19H16A2 2 0 0 0 18 17V11.5" />
          <path d="M2 10.5H6M2 15.5H6M9 19V22.5M12 19V22.5M15 19V22.5" />
          <rect x="8.5" y="9.5" width="7" height="7" rx="1.5" fill="currentColor" stroke="none" />
          <path d="M15 5L17.5 7.5L22.5 2.5" />
        </>
      ) : state === "elsewhere" ? (
        <>
          <path d="M12 7H8A2 2 0 0 0 6 9V17A2 2 0 0 0 8 19H16A2 2 0 0 0 18 17V11.5" />
          <path d="M2 10.5H6M2 15.5H6M9 19V22.5M12 19V22.5M15 19V22.5" />
          <rect x="9.5" y="10.5" width="5" height="5" rx="1" />
          <path d="M17 7L22 2M17.5 2H22V6.5" />
        </>
      ) : (
        <>
          <path d="M11.5 7H16A2 2 0 0 1 18 9V13.5" />
          <path d="M6 10.5V17A2 2 0 0 0 8 19H14.5" />
          <path d="M2 10.5H6M2 15.5H6M9 19V22.5M12 19V22.5" />
          <path d="M3 3L21 21" />
        </>
      )}
    </svg>
  );
}

export const glyphFor = (state: "none" | "pending" | "here" | "elsewhere"): ClickerGlyphState =>
  state === "here" ? "attached" : state === "elsewhere" ? "elsewhere" : state === "pending" ? "base" : "none";

/** The Phonepilot mark (design/brand/icon-master.svg without its background): a phone being clicked by the Keyboard's
 * pointer. Decorative. `live`: the pointer clicks and a ripple rings out now and then. */
export function LogoMark({ size = 32, live, className }: { size?: number; live?: boolean; className?: string }) {
  return (
    <svg className={["logo-mark", live ? "live" : "", className].filter(Boolean).join(" ")} width={size} height={size} viewBox="0 0 108 108" aria-hidden>
      <g transform="translate(1.5 -1.5)">
        <g className="logo-phone" transform="rotate(-12 50 54)">
          <rect x="31" y="18" width="38" height="70" rx="11" className="logo-drop" transform="translate(5 5)" />
          <rect x="31" y="18" width="38" height="70" rx="11" fill="#fff" stroke="#1A1033" strokeWidth="4" />
          <rect x="45" y="24" width="10" height="3.4" rx="1.7" fill="#1A1033" />
          <circle cx="50" cy="52" r="14.5" fill="none" stroke="#22D3EE" strokeWidth="2.6" opacity=".55" />
          <circle cx="50" cy="52" r="9" fill="none" stroke="#22D3EE" strokeWidth="3.4" />
          <circle cx="50" cy="52" r="4.2" fill="#22D3EE" />
          <circle cx="50" cy="52" r="9" className="logo-ripple" fill="none" stroke="#22D3EE" strokeWidth="3" />
        </g>
        <g transform="translate(52.5 53)">
          <g className="logo-pointer">
            <path d="M0 0 v27 l7.4 -7 l5.7 11.4 l5.9 -2.9 l-5.7 -11.3 l10.3 -.7 z" className="logo-drop" transform="translate(3.2 3.2)" strokeWidth="3.4" strokeLinejoin="round" />
            <path d="M0 0 v27 l7.4 -7 l5.7 11.4 l5.9 -2.9 l-5.7 -11.3 l10.3 -.7 z" fill="#FFD23F" stroke="#1A1033" strokeWidth="3.4" strokeLinejoin="round" />
          </g>
        </g>
      </g>
    </svg>
  );
}

/** Platform glyph: a phone outline (Android: a camera dot; iPhone: an island). */
export function PhoneGlyph({ platform, size = 24 }: { platform: "ios" | "android"; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round"
      strokeLinejoin="round" aria-hidden>
      <rect x="6" y="2.5" width="12" height="19" rx="2.5" />
      {platform === "ios" ? <path d="M10.5 5.5h3" /> : <circle cx="12" cy="5.5" r="0.6" fill="currentColor" />}
    </svg>
  );
}

/** Three square dots (system.md § Typing indicator). */
export function TypingSquares({ mini }: { mini?: boolean }) {
  return (
    <span className={`typing-squares${mini ? " mini" : ""}`} aria-hidden>
      <i /><i /><i />
    </span>
  );
}
