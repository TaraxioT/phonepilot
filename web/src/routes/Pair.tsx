import { useMemo, useState } from "react";
import { useLocation } from "react-router";
import { Card } from "../components/Card";
import { PrimaryButton } from "../components/PrimaryButton";
import { QrPanel } from "../components/QrPanel";

export type Pairing = { rigId: string; token: string };

/** `#r=<rigId>&t=<phoneToken>` from the pairing link. The fragment never reaches a server. */
export function parsePairingHash(hash: string): Pairing | null {
  const q = new URLSearchParams(hash.replace(/^#/, ""));
  const rigId = q.get("r")?.trim();
  const token = q.get("t")?.trim();
  return rigId && token ? { rigId, token } : null;
}

/** The custom-scheme fallback (contracts/src/api.ts): phonebridge://pair?u=<origin>&r=<rigId>&t=<phoneToken>. */
export function appPairingUri(origin: string, p: Pairing): string {
  return `phonebridge://pair?u=${encodeURIComponent(origin)}&r=${encodeURIComponent(p.rigId)}&t=${encodeURIComponent(p.token)}`;
}

export function isPhoneBrowser(nav: Pick<Navigator, "userAgent" | "maxTouchPoints"> = navigator): boolean {
  if (/Android|iPhone|iPad|iPod|Mobile/i.test(nav.userAgent)) return true;
  // iPadOS reports a Mac user agent; touch points give it away.
  return /Macintosh/.test(nav.userAgent) && nav.maxTouchPoints > 1;
}

/**
 * /pair: where the pairing link lands when PhoneBridge didn't open it (the app isn't installed, or the link was opened
 * on a computer). Public, outside Access: it makes no API calls and sends the code nowhere.
 */
export function Pair() {
  const { hash } = useLocation();
  const pairing = useMemo(() => parsePairingHash(hash), [hash]);
  const [phone] = useState(() => (typeof navigator === "undefined" ? true : isPhoneBrowser(navigator)));
  const origin = typeof location === "undefined" ? "" : location.origin;

  return (
    <div className="pair">
      <header className="topbar pair-bar">
        <div className="topbar-inner">
          <p className="pair-brand"><img src="/favicon.svg" alt="" width={32} height={32} /><span>PhoneBridge</span></p>
        </div>
      </header>
      <div className="ruler" aria-hidden />

      <main className="pair-body">
        <div className="pair-hero on-mat">
          <h1 className="display">{phone ? "Pair this phone with esp-auto" : "Open this link on the phone"}</h1>
          <p className="lede">
            esp-auto lets someone give {phone ? "this phone" : "a phone"} tasks from a website. The PhoneBridge app on the phone
            does the tapping.
          </p>
        </div>
        {!pairing ? (
          <Card title="This pairing link is incomplete">
            <p>Make a new one: on the esp-auto website, open Phones and press Add phone.</p>
          </Card>
        ) : phone ? (
          <>
            <Card legend="PhoneBridge didn't open?" title="Open it from here">
              <p className="muted">If the app is installed, this button hands it the pairing code.</p>
              <PrimaryButton href={appPairingUri(origin, pairing)}>Open in PhoneBridge</PrimaryButton>
            </Card>
            <Card legend="Don't have the app?" title="Get PhoneBridge">
              <p>Ask the person who set up esp-auto for the PhoneBridge app. Then scan the code on their screen again.</p>
            </Card>
          </>
        ) : (
          <Card legend="On a computer" title="Scan this with the phone's camera">
            <QrPanel value={`${origin}/pair${hash}`} label="Pairing link QR code" linkLabel="Pairing link"
              instruction="Or send the link to the phone and open it there. PhoneBridge opens and pairs by itself." />
          </Card>
        )}
        <p className="pair-foot on-mat">The pairing code stays in this link. This page doesn't send it anywhere.</p>
      </main>
    </div>
  );
}
