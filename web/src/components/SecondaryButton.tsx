import { type ButtonLikeProps, buttonLike } from "./Buttons";

/** Bench SecondaryButton: white, ink outline, 3/3 shadow. `compact` for small inline actions (Copy, Promote). */
export function SecondaryButton(props: ButtonLikeProps) {
  return buttonLike("btn-secondary", props);
}
