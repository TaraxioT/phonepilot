import { frameUrl } from "../api";

export type Marker = { kind: "tap" | "long_press"; x: number; y: number } | { kind: "swipe"; x: number; y: number; x2: number; y2: number };

/** A frame image with an optional marker at normalized (x, y) — where the action before it touched the screen. */
export function FrameWithMarker({ frameKey, w, h, alt, marker }: { frameKey: string; w: number; h: number; alt: string; marker?: Marker | null }) {
  return (
    <figure className="frame" style={{ aspectRatio: `${w} / ${h}` }}>
      <img src={frameUrl(frameKey)} alt={alt} width={w} height={h} loading="lazy" />
      {marker ? (
        <svg className="frame-marker" viewBox="0 0 1 1" preserveAspectRatio="none" aria-hidden>
          {marker.kind === "swipe" ? <line x1={marker.x} y1={marker.y} x2={marker.x2} y2={marker.y2} /> : null}
        </svg>
      ) : null}
      {marker ? (
        <span className="tap-marker" data-testid="tap-marker" data-kind={marker.kind} data-x={marker.x} data-y={marker.y}
          style={{ left: `${marker.x * 100}%`, top: `${marker.y * 100}%` }} aria-hidden />
      ) : null}
    </figure>
  );
}
