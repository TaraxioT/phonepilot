// /pair: where the pairing link lands when PhoneBridge didn't open it. Public (outside Access): it makes no API calls
// and sends the link's code nowhere (it sits in the fragment, which never reaches a server).
// - iPhone: this build can't open universal links, so the camera opens Safari here → Open in PhoneBridge
//   (phonebridge://pair?u=&p=&t=).
// - Android: the App Link opens PhoneBridge directly; landing here means the app isn't installed.
// - A computer: show the same link as a code for the phone's camera.
import { lazy, Suspense, useMemo, useState } from "react";
import { useLocation } from "react-router";
import { Button, Card, LogoMark, PhoneGlyph } from "../components/ui";

/** The QR library loads only when a code is shown, in its own chunk. */
const QrCode = lazy(() => import("../components/QrCode").then((m) => ({ default: m.QrCode })));

/** `#p=<phoneId>&t=<token>`, or the older `#r=<rigId>&t=<token>` (still accepted: the server resolves by token). */
export type Pairing = { phoneId?: string; rigId?: string; token: string };

export function parsePairingHash(hash: string): Pairing | null {
  const q = new URLSearchParams(hash.replace(/^#/, ""));
  const token = q.get("t")?.trim();
  const phoneId = q.get("p")?.trim();
  const rigId = q.get("r")?.trim();
  if (!token || (!phoneId && !rigId)) return null;
  return phoneId ? { phoneId, token } : { rigId: rigId!, token };
}

/** phonebridge://pair?u=<origin>&p=<phoneId>&t=<token> (r= for an old link). */
export function appPairingUri(origin: string, p: Pairing): string {
  const id = p.phoneId ? `p=${encodeURIComponent(p.phoneId)}` : `r=${encodeURIComponent(p.rigId!)}`;
  return `phonebridge://pair?u=${encodeURIComponent(origin)}&${id}&t=${encodeURIComponent(p.token)}`;
}

export type Device = "iphone" | "android" | "computer";

export function deviceKind(nav: Pick<Navigator, "userAgent" | "maxTouchPoints"> = navigator): Device {
  if (/iPhone|iPad|iPod/i.test(nav.userAgent)) return "iphone";
  // iPadOS reports a Mac user agent; touch points give it away.
  if (/Macintosh/.test(nav.userAgent) && nav.maxTouchPoints > 1) return "iphone";
  if (/Android/i.test(nav.userAgent)) return "android";
  return "computer";
}

export function Pair() {
  const { hash } = useLocation();
  const pairing = useMemo(() => parsePairingHash(hash), [hash]);
  const [device] = useState<Device>(() => (typeof navigator === "undefined" ? "computer" : deviceKind(navigator)));
  const origin = typeof location === "undefined" ? "" : location.origin;

  return (
    <div className="pair">
      <main className="pair-body">
        <p className="brand pair-mark"><LogoMark size={40} live /><span className="wordmark">Phonepilot</span></p>
        {!pairing ? (
          <Card className="pair-card">
            <h1 className="title">This link is incomplete</h1>
            <p>Make a new one: on the computer, open Phonepilot and press Add phone.</p>
          </Card>
        ) : device === "iphone" ? (
          <Card className="pair-card">
            <span className="pair-glyph"><PhoneGlyph platform="ios" size={48} /></span>
            <h1 className="title">Link this iPhone to Phonepilot</h1>
            <p>Phonepilot links the iPhone, then shows you how to let the AI see the screen.</p>
            <Button kind="primary" size="lg" href={appPairingUri(origin, pairing)}>Open in Phonepilot</Button>
            <p className="muted">Nothing happens? The Phonepilot app isn't on this iPhone yet. Ask whoever set up Phonepilot to install it, then scan the code again.</p>
          </Card>
        ) : device === "android" ? (
          <Card className="pair-card">
            <span className="pair-glyph"><PhoneGlyph platform="android" size={48} /></span>
            <h1 className="title">Get the Phonepilot app first</h1>
            <p>With Phonepilot installed, this link opens it and links the phone by itself. Install it, then scan the code on the computer again.</p>
            <p className="muted">Ask whoever set up Phonepilot for the Phonepilot app.</p>
            <Button kind="secondary" href={appPairingUri(origin, pairing)}>Open in Phonepilot</Button>
          </Card>
        ) : (
          <Card className="pair-card">
            <h1 className="title">Open this link on the phone</h1>
            <p>Scan this with the phone's camera. Phonepilot opens and links the phone.</p>
            <div className="pair-qr">
              <Suspense fallback={<div className="qr qr-loading" aria-hidden />}>
                <QrCode value={`${origin}/pair${hash}`} label="Code for the phone's camera" />
              </Suspense>
            </div>
          </Card>
        )}
        <p className="pair-foot">This page doesn't send the link's code anywhere.</p>
      </main>
    </div>
  );
}
