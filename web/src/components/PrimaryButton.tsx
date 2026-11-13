import { type ButtonLikeProps, buttonLike } from "./Buttons";

/** Bench PrimaryButton: jumper-wire blue, ink outline, presses into the mat, height 52, full width on phones. One per screen. */
export function PrimaryButton(props: ButtonLikeProps) {
  return buttonLike("btn-primary", props);
}
