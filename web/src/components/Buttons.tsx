import type { AnchorHTMLAttributes, ButtonHTMLAttributes, ReactNode } from "react";
import { Link, type LinkProps } from "react-router";

type Common = { compact?: boolean; className?: string; children: ReactNode };
export type ButtonLikeProps = Common & (
  | ({ to: string; href?: never } & Omit<LinkProps, "to" | "className" | "children">)
  | ({ href: string; to?: never } & AnchorHTMLAttributes<HTMLAnchorElement>)
  | ({ to?: never; href?: never } & ButtonHTMLAttributes<HTMLButtonElement>)
);

/** A button, a router link (`to`) or a plain link (`href`), all with one look. */
export function buttonLike(base: string, { compact, className, children, ...rest }: ButtonLikeProps) {
  const cls = [base, compact ? "btn-compact" : null, className].filter(Boolean).join(" ");
  if ("to" in rest && rest.to !== undefined) {
    const { to, ...a } = rest as { to: string } & Omit<LinkProps, "to">;
    return <Link to={to} className={cls} {...a}>{children}</Link>;
  }
  if ("href" in rest && rest.href !== undefined) {
    return <a className={cls} {...(rest as AnchorHTMLAttributes<HTMLAnchorElement>)}>{children}</a>;
  }
  const b = rest as ButtonHTMLAttributes<HTMLButtonElement>;
  return <button type="button" className={cls} {...b}>{children}</button>;
}
