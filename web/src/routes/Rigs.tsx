import type { CreateRigResponse, Platform } from "@esp-auto/contracts";
import { useState } from "react";
import { Link } from "react-router";
import { useCreateRig, useRigs } from "../api";
import { ErrorNote } from "../components/ErrorNote";
import { QrCode } from "../components/QrCode";
import { PhaseTag, StatusBadge } from "../components/StatusBadge";
import { formatAgo } from "../format";

export function Rigs() {
  const rigs = useRigs();
  const [adding, setAdding] = useState(false);
  const create = useCreateRig();

  return (
    <section className="stack">
      <header className="page-head">
        <div>
          <p className="legend">Your bench</p>
          <h1>Phones</h1>
        </div>
        {!adding && !create.data ? (
          <button type="button" className="btn" onClick={() => setAdding(true)}>Add phone</button>
        ) : null}
      </header>

      {create.data ? (
        <TokenReveal tokens={create.data} onDone={() => create.reset()} />
      ) : adding ? (
        <AddRigForm pending={create.isPending} error={create.error} onCancel={() => setAdding(false)}
          onSubmit={(body) => create.mutate(body, { onSuccess: () => setAdding(false) })} />
      ) : null}

      <ErrorNote error={rigs.error} action="Loading phones" />
      {rigs.data && rigs.data.rigs.length === 0 ? (
        <p className="empty">No phones yet. Add one, then pair its board and the PhoneBridge app with the tokens it shows.</p>
      ) : null}
      <ul className="rig-grid">
        {rigs.data?.rigs.map((r) => (
          <li key={r.id}>
            <article className="rig-card" aria-label={r.name}>
              <Link to={`/rigs/${encodeURIComponent(r.id)}`} className="rig-card-link">
                <span className="rig-card-top">
                  <span className="platform">{r.platform === "ios" ? "iOS" : "Android"}</span>
                  <PhaseTag status={r.status} />
                </span>
                <h2 className="rig-name">{r.name}</h2>
                <StatusBadge status={r.status} />
                <span className="rig-meta mono">
                  {r.id}
                  {r.status.bridge.lastSeen ? ` · seen ${formatAgo(r.status.bridge.lastSeen)}` : ""}
                </span>
              </Link>
            </article>
          </li>
        ))}
      </ul>
    </section>
  );
}

function AddRigForm(props: { pending: boolean; error: unknown; onCancel: () => void; onSubmit: (b: { name: string; platform: Platform }) => void }) {
  const [name, setName] = useState("");
  const [platform, setPlatform] = useState<Platform | null>(null);
  return (
    <form className="panel form" onSubmit={(e) => { e.preventDefault(); if (name.trim() && platform) props.onSubmit({ name: name.trim(), platform }); }}>
      <h2 className="panel-title">New rig</h2>
      <label className="field">
        <span className="legend">Name</span>
        <input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} required placeholder="e.g. iPhone 16 Pro" autoFocus />
      </label>
      <fieldset className="field">
        <legend className="legend">Phone</legend>
        <div className="segmented">
          {(["ios", "android"] as const).map((p) => (
            <label key={p}>
              <input type="radio" name="platform" value={p} checked={platform === p} onChange={() => setPlatform(p)} required />
              <span>{p === "ios" ? "iOS" : "Android"}</span>
            </label>
          ))}
        </div>
      </fieldset>
      <ErrorNote error={props.error} action="Creating the rig" />
      <div className="row">
        <button type="submit" className="btn" disabled={props.pending || !name.trim() || !platform}>Create rig</button>
        <button type="button" className="btn-quiet" onClick={props.onCancel}>Cancel</button>
      </div>
    </form>
  );
}

/** The only time the tokens exist in the UI: they're held in the mutation result and dropped on "I saved these". */
function TokenReveal({ tokens, onDone }: { tokens: CreateRigResponse; onDone: () => void }) {
  return (
    <section className="panel reveal" role="region" aria-label="New rig tokens">
      <header className="reveal-head">
        <h2 className="panel-title">Pair rig <span className="mono">{tokens.rigId}</span></h2>
        <p className="warn-text">These tokens are shown once. Only their hashes are stored, so copy them now.</p>
      </header>
      <div className="reveal-body">
        <div className="reveal-qr">
          <QrCode value={tokens.phonePairingUri} label="Phone pairing QR code" />
          <p className="small">Scan with the phone app to pair the phone.</p>
        </div>
        <dl className="secrets">
          <Secret label="Bridge token" value={tokens.bridgeToken} hint="Enter in the bridge's setup page." />
          <Secret label="Phone token" value={tokens.phoneToken} />
          <Secret label="Phone pairing link" value={tokens.phonePairingUri} />
        </dl>
      </div>
      <button type="button" className="btn" onClick={onDone}>I saved these</button>
    </section>
  );
}

function Secret({ label, value, hint }: { label: string; value: string; hint?: string }) {
  const [copied, setCopied] = useState(false);
  const id = `secret-${label.replaceAll(" ", "-").toLowerCase()}`;
  return (
    <div className="secret">
      <dt id={id} className="legend">{label}</dt>
      <dd>
        <code aria-labelledby={id} className="secret-value">{value}</code>
        <button type="button" className="btn-quiet btn-small"
          onClick={() => void navigator.clipboard?.writeText(value).then(() => setCopied(true), () => setCopied(false))}>
          {copied ? "Copied" : "Copy"}
        </button>
        {hint ? <span className="small">{hint}</span> : null}
      </dd>
    </div>
  );
}
