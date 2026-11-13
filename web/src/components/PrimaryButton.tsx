import { type ButtonLikeProps, buttonLike } from "./Buttons";

/** Console PrimaryButton: filled accent, height 52, full width on phones. One per screen. */
export function PrimaryButton(props: ButtonLikeProps) {
  return buttonLike("btn-primary", props);
}
