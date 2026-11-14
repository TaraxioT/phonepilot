// Sheets: a centred dialog at 768 px and up, a bottom sheet below (system.md § Sheets). Esc closes the top one; focus
// is trapped inside and returns to whatever opened it.
import { type ReactNode, useEffect, useId, useRef } from "react";
import { createPortal } from "react-dom";
import { X } from "lucide-react";
import { Button } from "./ui";

const stack: symbol[] = [];
/** True while any sheet (or the ⌘K switcher) is open: Esc belongs to it. */
export const sheetOpen = () => stack.length > 0;

const FOCUSABLE = "a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex='-1'])";

export function Sheet({ title, onClose, children, footer, label, className, wide, initialFocus }: {
  title: ReactNode;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  /** Accessible name when the title isn't plain text. */
  label?: string;
  className?: string;
  wide?: boolean;
  /** CSS selector inside the sheet to focus first (default: the first focusable that isn't the close button). */
  initialFocus?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useEffect(() => {
    const me = Symbol("sheet");
    stack.push(me);
    const opener = document.activeElement as HTMLElement | null;
    const el = ref.current!;
    const first = (initialFocus ? el.querySelector<HTMLElement>(initialFocus) : null)
      ?? [...el.querySelectorAll<HTMLElement>(FOCUSABLE)].find((x) => !x.classList.contains("sheet-close"))
      ?? el;
    first.focus();
    const onKey = (e: KeyboardEvent) => {
      if (stack.at(-1) !== me) return;
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        closeRef.current();
        return;
      }
      if (e.key !== "Tab") return;
      const items = [...el.querySelectorAll<HTMLElement>(FOCUSABLE)];
      if (!items.length) return;
      const a = items[0]!;
      const z = items.at(-1)!;
      if (e.shiftKey && document.activeElement === a) {
        e.preventDefault();
        z.focus();
      } else if (!e.shiftKey && document.activeElement === z) {
        e.preventDefault();
        a.focus();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      stack.splice(stack.indexOf(me), 1);
      if (opener && document.contains(opener)) opener.focus();
    };
    // Mount once: the stack slot and focus trap belong to this sheet's lifetime.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return createPortal(
    <div className="sheet-layer">
      <div className="scrim" onClick={() => closeRef.current()} aria-hidden />
      <div ref={ref} className={["sheet", wide ? "sheet-wide" : "", className].filter(Boolean).join(" ")} role="dialog" aria-modal="true"
        aria-labelledby={label ? undefined : titleId} aria-label={label} tabIndex={-1}>
        <header className="sheet-head">
          <h2 id={titleId} className="sheet-title">{title}</h2>
          <Button kind="icon" size="sm" className="sheet-close" aria-label="Close" onClick={() => closeRef.current()} icon={<X size={18} />} />
        </header>
        <div className="sheet-body">{children}</div>
        {footer ? <footer className="sheet-foot">{footer}</footer> : null}
      </div>
    </div>,
    document.body,
  );
}
