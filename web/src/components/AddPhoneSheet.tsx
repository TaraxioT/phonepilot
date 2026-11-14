// Add phone (decisions §4.1): POST /api/phones, a QR of the pairing link, then each setup step ticks as the phone
// reports it over its UI socket. Closes into the new phone's conversation.
import type { PhoneSummary, SetupStep } from "@esp-auto/contracts";
import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { api, putPhone, useCreatePhone, usePhones, useRenamePhone } from "../api";
import { errorText } from "../errors";
import { ADD_PHONE_STEPS, stepHint, stepTitle } from "../phones";
import { QrCode } from "./QrCode";
import { Sheet } from "./Sheet";
import { Button, Stamp, type StampState } from "./ui";
import { useQueryClient } from "@tanstack/react-query";

/** How long the finished list stays on screen before the sheet closes into the conversation. */
const CLOSE_AFTER_MS = 1_200;

export function stepStates(phone: PhoneSummary | undefined, steps: SetupStep[]): Record<SetupStep, StampState> {
  const out = {} as Record<SetupStep, StampState>;
  let current = false;
  for (const s of steps) {
    const rec = phone?.setup[s];
    if (rec?.state === "done") out[s] = "done";
    else if (rec?.state === "failed") out[s] = "failed";
    else if (rec?.state === "skipped") out[s] = "skipped";
    else if (!current) {
      out[s] = "current";
      current = true;
    } else out[s] = "pending";
  }
  return out;
}

export function SetupSteps({ phone, steps }: { phone: PhoneSummary | undefined; steps: SetupStep[] }) {
  const states = stepStates(phone, steps);
  const platform = phone?.platform ?? "android";
  const first = useRef<Record<string, StampState>>(states);
  return (
    <ol className="setup-steps" aria-label="Setup steps">
      {steps.map((s) => {
        const st = states[s];
        const rec = phone?.setup[s];
        const detail = st === "done" ? (s === "linked" && phone ? `Linked as ${phone.name}` : rec?.detail)
          : st === "failed" ? (rec?.detail ?? "That didn't work. Try again on the phone.")
          : st === "skipped" ? "Not needed" : st === "current" ? stepHint(s, platform) : undefined;
        return (
          <li key={s} className="setup-step" data-state={st} aria-label={`${stepTitle(s, platform)}: ${st === "current" ? "waiting" : st}`}>
            <Stamp state={st} large animate={first.current[s] !== st && (st === "done" || st === "failed")} />
            <span className="setup-text">
              <span className="setup-title">{stepTitle(s, platform)}</span>
              {detail ? <span className="setup-detail">{detail}</span> : null}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

export function AddPhoneSheet({ onClose }: { onClose: () => void }) {
  const create = useCreatePhone();
  const started = useRef(false);
  const navigate = useNavigate();
  const qc = useQueryClient();
  const phones = usePhones();
  const created = create.data;
  const phone = created ? phones.data?.phones.find((p) => p.id === created.phoneId) : undefined;
  const [name, setName] = useState<string | null>(null);
  const rename = useRenamePhone(created?.phoneId ?? "");

  // StrictMode mounts effects twice; the ref keeps it to one phone per sheet.
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    create.mutate(undefined);
  }, [create]);

  // Make sure the new phone is in the list (its socket opens from there), even before the refetch lands.
  useEffect(() => {
    if (!created || phone) return;
    void api.phone(created.phoneId).then((p) => putPhone(qc, p), () => undefined);
  }, [created, phone, qc]);

  const linked = phone?.setup.linked?.state === "done";
  const allDone = !!phone && (ADD_PHONE_STEPS.every((s) => ["done", "skipped"].includes(phone.setup[s]?.state ?? "")) || phone.setup.ready?.state === "done");

  const close = (open: boolean) => {
    if (created && !linked) {
      // Nobody scanned the code: the link can't be shown again, so the half-added phone goes.
      void api.deletePhone(created.phoneId).finally(() => void qc.invalidateQueries({ queryKey: ["phones"] }));
      onClose();
      return;
    }
    onClose();
    if (created && open) navigate(`/phones/${encodeURIComponent(created.phoneId)}`);
  };
  const closeRef = useRef(close);
  closeRef.current = close;

  useEffect(() => {
    if (!allDone) return;
    const t = setTimeout(() => closeRef.current(true), CLOSE_AFTER_MS);
    return () => clearTimeout(t);
  }, [allDone]);

  const shownName = name ?? phone?.name ?? "";
  const saveName = () => {
    const n = shownName.trim();
    if (created && phone && n && n !== phone.name) rename.mutate(n);
  };

  return (
    <Sheet title="Add phone" onClose={() => close(true)} wide footer={
      linked ? (
        <Button kind="primary" onClick={() => close(true)}>Open {phone?.name ?? "the phone"}</Button>
      ) : (
        <Button kind="secondary" onClick={() => close(false)}>Cancel</Button>
      )
    }>
      {create.error ? <p className="inline-error" role="alert">{errorText(create.error)}</p> : null}
      <div className="add-phone">
        <div className="add-qr">
          {created ? <QrCode value={created.pairingLink} label="Code for the phone's camera" /> : <div className="qr qr-loading" aria-hidden />}
          <p className="add-instruction">Scan with the phone's camera</p>
          <p className="add-sub">PhoneBridge opens and links by itself. On an iPhone, tap Open in PhoneBridge.</p>
        </div>
        <div className="add-side">
          {created && phone ? (
            <label className="field">
              <span className="label">Name</span>
              <input value={shownName} maxLength={80} onChange={(e) => setName(e.target.value)} onBlur={saveName}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    saveName();
                  }
                }} />
            </label>
          ) : null}
          <SetupSteps phone={phone} steps={ADD_PHONE_STEPS} />
          {allDone ? <p className="add-next" role="status">{phone?.name} is linked. Next: attach a Clicker.</p> : null}
        </div>
      </div>
    </Sheet>
  );
}
