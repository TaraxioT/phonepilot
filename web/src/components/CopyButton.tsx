import { useState } from "react";
import { SecondaryButton } from "./SecondaryButton";

/** Copies `value` to the clipboard; says "Copied" once it has. */
export function CopyButton({ value, label }: { value: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <SecondaryButton compact aria-label={label}
      onClick={() => void navigator.clipboard?.writeText(value).then(() => setCopied(true), () => setCopied(false))}>
      {copied ? "Copied" : "Copy"}
    </SecondaryButton>
  );
}
