import type { PhoneSummary, RecipeSummary } from "@phonepilot/contracts";
import { useState } from "react";
import { useSchedule } from "../api";
import { errorText } from "../errors";
import { type Param, ParamField } from "./ParamField";
import { Button, Card } from "./ui";

const CRON = /^\s*(\S+\s+){4}\S+\s*$/;

/** A routine's schedule on one phone. Cron runs in UTC. A schedule whose phone is gone is paused: "Needs a phone". */
export function ScheduleForm({ recipe, phones, params }: { recipe: RecipeSummary; phones: PhoneSummary[]; params: Param[] }) {
  const save = useSchedule(recipe.id);
  const s = recipe.schedule;
  const current = s?.phoneId && phones.some((p) => p.id === s.phoneId) ? s.phoneId : "";
  const [cron, setCron] = useState(s?.cron ?? "");
  const [phoneId, setPhoneId] = useState(current || (phones.length === 1 ? phones[0]!.id : ""));
  const [values, setValues] = useState<Record<string, string>>(() => Object.fromEntries(params.map((p) => [p.name, s?.params[p.name] ?? ""])));
  const cronOk = CRON.test(cron);
  const complete = cronOk && !!phoneId && params.every((p) => values[p.name]?.trim());
  const phoneName = phones.find((p) => p.id === s?.phoneId)?.name;

  return (
    <Card label="Schedule" aria-label="Schedule">
      <form className="form" onSubmit={(e) => {
        e.preventDefault();
        if (complete) save.mutate({ cron: cron.trim(), phoneId, params: Object.fromEntries(params.map((p) => [p.name, values[p.name]!.trim()])) });
      }}>
        {s?.needsPhone ? (
          <p className="note" data-tone="warning" role="status">Paused: needs a phone. Pick a phone and save to start it again.</p>
        ) : (
          <p className="muted">{s ? <>Runs <code>{s.cron}</code> on {phoneName ?? "a phone"}.</> : "Not scheduled."}</p>
        )}
        <label className="field">
          <span className="label">When (cron, UTC)</span>
          <input value={cron} onChange={(e) => setCron(e.target.value)} placeholder="0 7 * * 1-5" className="mono"
            aria-invalid={cron !== "" && !cronOk} aria-describedby="cron-help" />
        </label>
        <span id="cron-help" className="small muted">Five fields: minute hour day month weekday. “0 7 * * 1-5” is 07:00 UTC on weekdays.</span>
        <label className="field">
          <span className="label">Phone</span>
          <select value={phoneId} onChange={(e) => setPhoneId(e.target.value)} aria-label="Phone for the schedule">
            <option value="" disabled>{phones.length ? "Choose a phone" : `No ${recipe.platform === "ios" ? "iPhone" : "Android phone"} yet`}</option>
            {phones.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </label>
        {params.map((p) => (
          <ParamField key={p.name} param={p} value={values[p.name] ?? ""} onChange={(v) => setValues({ ...values, [p.name]: v })} />
        ))}
        {save.error ? <p className="inline-error" role="alert">{errorText(save.error)}</p> : null}
        <div className="card-actions">
          <Button kind="secondary" size="sm" type="submit" disabled={!complete} busy={save.isPending}>Save schedule</Button>
          {s ? (
            <Button kind="ghost" size="sm" disabled={save.isPending}
              onClick={() => save.mutate({ cron: null, params: {} }, { onSuccess: () => setCron("") })}>
              Remove schedule
            </Button>
          ) : null}
        </div>
      </form>
    </Card>
  );
}
