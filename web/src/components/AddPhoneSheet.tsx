// Add phone (decisions §4.1): POST /api/phones, a QR of the pairing link, then each setup step ticks as the phone
// reports it over its UI socket. Then "Attach Clicker" goes straight on to the Clicker (closing into the conversation
// by itself only when the phone already has one).
import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { api, putPhone, useCreatePhone, usePhones, useRenamePhone } from "../api";
import { errorText } from "../errors";
import { ADD_PHONE_STEPS } from "../phones";
import { useShell } from "./AppShell";
import { SetupSteps } from "./SetupSteps";
import { Sheet } from "./Sheet";
import { Button } from "./ui";
import { useQueryClient } from "@tanstack/react-query";

/** The QR library loads only when a code is shown (Add phone, /pair), in its own chunk. */
const QrCode = lazy(() => import("./QrCode").then((m) => ({ default: m.QrCode })));

/** How long the finished list stays on screen before the sheet closes into the conversation. */
const CLOSE_AFTER_MS = 1_200;

export function AddPhoneSheet({ onClose }: { onClose: () => void }) {
  const create = useCreatePhone();
  const started = useRef(false);
  const closed = useRef(false);
  const navigate = useNavigate();
  const qc = useQueryClient();
  const shell = useShell();
  const phones = usePhones();
  const created = create.data;
  const phone = created ? phones.data?.phones.find((p) => p.id === created.phoneId) : undefined;
  const [name, setName] = useState<string | null>(null);
  const rename = useRenamePhone(created?.phoneId ?? "");

  // StrictMode mounts effects twice; the ref keeps it to one phone per sheet.
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    create.mutateAsync(undefined).then((r) => {
      // Closed before the phone existed: nobody can scan its code any more, so it goes like a cancelled one.
      if (closed.current) void api.deletePhone(r.phoneId).finally(() => void qc.invalidateQueries({ queryKey: ["phones"] }));
    }, () => undefined);
  }, [create, qc]);

  // Make sure the new phone is in the list (its socket opens from there), even before the refetch lands.
  useEffect(() => {
    if (!created || phone) return;
    void api.phone(created.phoneId).then((p) => putPhone(qc, p), () => undefined);
  }, [created, phone, qc]);

  const linked = phone?.setup.linked?.state === "done";
  const allDone = !!phone && (ADD_PHONE_STEPS.every((s) => ["done", "skipped"].includes(phone.setup[s]?.state ?? "")) || phone.setup.ready?.state === "done");

  const close = (open: boolean) => {
    closed.current = true;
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

  // The next step is the Clicker: with none yet, the sheet stays open on "Attach Clicker" instead of closing by itself.
  const needsClicker = phone?.clicker.state === "none";
  useEffect(() => {
    if (!allDone || needsClicker) return;
    const t = setTimeout(() => closeRef.current(true), CLOSE_AFTER_MS);
    return () => clearTimeout(t);
  }, [allDone, needsClicker]);
  const attachNext = () => {
    const id = created?.phoneId;
    close(true);
    if (id) shell.attach(id);
  };

  const shownName = name ?? phone?.name ?? "";
  const saveName = () => {
    const n = shownName.trim();
    if (created && phone && n && n !== phone.name) rename.mutate(n);
  };

  return (
    <Sheet title="Add phone" onClose={() => close(true)} wide footer={
      allDone && needsClicker ? (
        <>
          <Button kind="secondary" onClick={() => close(true)}>Open {phone?.name ?? "the phone"}</Button>
          <Button kind="primary" onClick={attachNext}>Attach Phonepilot Keyboard</Button>
        </>
      ) : linked ? (
        <Button kind="primary" onClick={() => close(true)}>Open {phone?.name ?? "the phone"}</Button>
      ) : (
        <Button kind="secondary" onClick={() => close(false)}>Cancel</Button>
      )
    }>
      {create.error ? <p className="inline-error" role="alert">{errorText(create.error)}</p> : null}
      <div className="add-phone">
        <div className="add-qr">
          {created ? (
            <Suspense fallback={<div className="qr qr-loading" aria-hidden />}>
              <QrCode value={created.pairingLink} label="Code for the phone's camera" />
            </Suspense>
          ) : <div className="qr qr-loading" aria-hidden />}
          <p className="add-instruction">Scan with the phone's camera</p>
          <p className="add-sub">Phonepilot opens and links by itself. On an iPhone, tap Open in Phonepilot.</p>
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
          {allDone ? <p className="add-next" role="status">{phone?.name} is linked. Next: attach a Phonepilot Keyboard.</p> : null}
        </div>
      </div>
    </Sheet>
  );
}
