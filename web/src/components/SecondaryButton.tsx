import { type ButtonLikeProps, buttonLike } from "./Buttons";

/** Console SecondaryButton: transparent, 1 px line, ink text. `compact` for small inline actions (Copy, Promote). */
export function SecondaryButton(props: ButtonLikeProps) {
  return buttonLike("btn-secondary", props);
}
