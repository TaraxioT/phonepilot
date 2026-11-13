import type { HTMLAttributes, ReactNode } from "react";

type CardProps = HTMLAttributes<HTMLElement> & {
  as?: "section" | "div" | "article" | "form" | "aside";
  /** Condensed legend above the title. */
  legend?: ReactNode;
  title?: ReactNode;
  /** Something at the end of the title line (a lamp, a small button). */
  aside?: ReactNode;
};

/** Bench Card: white on the mat, 2.5 px ink outline, 4/4 hard shadow. Title in the display face, an optional legend above it. */
export function Card({ as: Tag = "section", legend, title, aside, className, children, ...rest }: CardProps) {
  const head = legend || title || aside;
  return (
    <Tag className={className ? `card ${className}` : "card"} {...rest}>
      {head ? (
        <header className="card-head">
          <div className="card-heading">
            {legend ? <p className="legend">{legend}</p> : null}
            {title ? <h2 className="card-title">{title}</h2> : null}
          </div>
          {aside ? <div className="card-aside">{aside}</div> : null}
        </header>
      ) : null}
      {children}
    </Tag>
  );
}
