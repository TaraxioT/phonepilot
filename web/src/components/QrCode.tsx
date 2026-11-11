import QR from "qrcode";
import { useEffect, useState } from "react";

/** Renders `value` as an inline SVG QR code. `data-value` holds exactly what is encoded. */
export function QrCode({ value, label }: { value: string; label: string }) {
  const [svg, setSvg] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    QR.toString(value, { type: "svg", margin: 1, errorCorrectionLevel: "M" }).then((s) => live && setSvg(s), () => live && setSvg(null));
    return () => {
      live = false;
    };
  }, [value]);
  return (
    <div className="qr" role="img" aria-label={label} data-value={svg ? value : undefined}
      dangerouslySetInnerHTML={svg ? { __html: svg } : undefined} />
  );
}
