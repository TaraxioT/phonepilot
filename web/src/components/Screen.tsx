// Phone screens: the sidebar's mini screen, screenshots with tap markers (the Clicker's tap echo), and the viewer.
import type { PhoneSummary } from "@phonepilot/contracts";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { type CSSProperties, useEffect, useState } from "react";
import { frameUrl } from "../api";
import { dotState } from "../phones";
import type { Marker, Shot } from "../timeline";
import { Sheet } from "./Sheet";
import { Button, PhoneGlyph, StatusDot } from "./ui";

/** Crossfades to each new image over the old one (motion.screenCrossfade); the old one goes once the new has loaded. */
function Crossfade({ src, alt }: { src: string | null; alt: string }) {
  const [shown, setShown] = useState<string | null>(src);
  const [incoming, setIncoming] = useState<string | null>(null);
  useEffect(() => {
    if (src && src !== shown) setIncoming(src);
  }, [src, shown]);
  return (
    <>
      {shown ? <img className="screen-img" src={shown} alt={alt} draggable={false} /> : null}
      {incoming ? (
        <img className="screen-img screen-incoming" src={incoming} alt="" aria-hidden draggable={false}
          onLoad={() => {
            setShown(incoming);
            setIncoming(null);
          }}
          onError={() => setIncoming(null)} />
      ) : null}
    </>
  );
}

/** The phone's avatar: its latest screen, dimmed when offline, the status dot on the corner. */
export function MiniScreen({ phone, frameKey, src }: { phone: PhoneSummary; frameKey: string | null; src?: string | null }) {
  const state = dotState(phone);
  const url = src ?? (frameKey ? frameUrl(frameKey) : null);
  return (
    <span className="mini-screen" data-offline={phone.online ? undefined : "true"}>
      {url ? <Crossfade src={url} alt="" /> : <span className="mini-empty"><PhoneGlyph platform={phone.platform} size={18} /></span>}
      <StatusDot state={state} className="mini-dot" />
    </span>
  );
}

/** Tap, long press, swipe and typing markers at normalised coordinates; numbered when there is more than one. */
export function Markers({ markers }: { markers: Marker[] }) {
  if (!markers.length) return null;
  const numbered = markers.length > 1;
  return (
    <span className="markers" aria-hidden>
      {markers.map((m, i) => m.kind === "swipe" ? (
        <svg key={i} className="marker-swipe" viewBox="0 0 100 100" preserveAspectRatio="none" data-testid="tap-marker" data-kind="swipe"
          data-x={m.x} data-y={m.y} data-by={m.by}>
          <line x1={m.x * 100} y1={m.y * 100} x2={m.x2 * 100} y2={m.y2 * 100} className="swipe-outline" />
          <line x1={m.x * 100} y1={m.y * 100} x2={m.x2 * 100} y2={m.y2 * 100} className="swipe-line" />
        </svg>
      ) : (
        <span key={i} className="marker" data-testid="tap-marker" data-kind={m.kind} data-x={m.x} data-y={m.y} data-by={m.by}
          style={{ left: `${m.x * 100}%`, top: `${m.y * 100}%` }}>
          {numbered ? <span className="marker-tag">{i + 1}</span> : null}
        </span>
      ))}
    </span>
  );
}

/** The inline style that gives a frame the screen's exact aspect; --screen-ar lets CSS size it from a height limit. */
export const screenAspect = (w: number, h: number) => ({ aspectRatio: `${w} / ${h}`, "--screen-ar": w / h }) as CSSProperties;

/** A screenshot in a frame of its own aspect, with its markers. */
export function ScreenFrame({ frameKey, w, h, markers = [], alt, className, fresh }: {
  frameKey: string | null; w: number; h: number; markers?: Marker[]; alt: string; className?: string; fresh?: boolean;
}) {
  return (
    <span className={["screen", className].filter(Boolean).join(" ")} style={screenAspect(w, h)}>
      {frameKey ? <Crossfade src={frameUrl(frameKey)} alt={alt} /> : null}
      <span className={fresh ? "markers-wrap fresh" : "markers-wrap"}><Markers markers={markers} /></span>
    </span>
  );
}

/** A screenshot as its own bubble: tap or Enter opens it full size. */
export function ImageBubble({ shot, onOpen }: { shot: Shot; onOpen: () => void }) {
  return (
    <figure className="image-bubble">
      <button type="button" className="image-open" onClick={onOpen} aria-label={`Open screenshot: ${shot.caption}`}>
        <ScreenFrame frameKey={shot.frameKey} w={shot.w} h={shot.h} markers={shot.markers} alt={shot.caption} />
      </button>
      <figcaption className="caption">{shot.caption}</figcaption>
    </figure>
  );
}

/** Full-size screenshots of one task with ← → between them. */
export function ShotViewer({ shots, index, onIndex, onClose }: { shots: Shot[]; index: number; onIndex: (i: number) => void; onClose: () => void }) {
  const shot = shots[index]!;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "ArrowLeft" && index > 0) onIndex(index - 1);
      if (e.key === "ArrowRight" && index < shots.length - 1) onIndex(index + 1);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [index, shots.length, onIndex]);
  return (
    <Sheet title={`Screenshot ${index + 1} of ${shots.length}`} onClose={onClose} className="viewer">
      <div className="viewer-body">
        <Button kind="icon" aria-label="Previous screenshot" disabled={index === 0} onClick={() => onIndex(index - 1)} icon={<ChevronLeft size={20} />} />
        <ScreenFrame frameKey={shot.frameKey} w={shot.w} h={shot.h} markers={shot.markers} alt={shot.caption} className="viewer-screen" />
        <Button kind="icon" aria-label="Next screenshot" disabled={index === shots.length - 1} onClick={() => onIndex(index + 1)} icon={<ChevronRight size={20} />} />
      </div>
      <p className="caption viewer-caption">{shot.caption}</p>
    </Sheet>
  );
}
