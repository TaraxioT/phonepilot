import type { RecipeSummary, Rig } from "@esp-auto/contracts";
import { useState } from "react";
import { useSchedule } from "../api";
import { ErrorNote } from "./ErrorNote";
import { type Param, ParamField } from "./ParamField";
import { Card } from "./Card";
import { SecondaryButton } from "./SecondaryButton";

const CRON = /^\s*(\S+\s+){4}\S+\s*$/;

/** Cron schedule for a recipe. Cloudflare cron triggers run in UTC. */
export function ScheduleForm({ recipe, rigs, params }: { recipe: RecipeSummary; rigs: Rig[]; params: Param[] }) {
  const save = useSchedule(recipe.id);
  const s = recipe.schedule;
  const [cron, setCron] = useState(s?.cron ?? "");
  const [rigId, setRigId] = useState(s?.rigId ?? rigs[0]?.id ?? "");
  const [values, setValues] = useState<Record<string, string>>(() => Object.fromEntries(params.map((p) => [p.name, s?.params[p.name] ?? ""])));
  const cronOk = CRON.test(cron);
  const complete = cronOk && !!rigId && params.every((p) => values[p.name]?.trim());

  return (
    <Card as="form" title="Schedule" className="form" aria-label="Schedule" onSubmit={(e) => {
      e.preventDefault();
      if (complete) save.mutate({ cron: cron.trim(), rigId, params: Object.fromEntries(params.map((p) => [p.name, values[p.name]!.trim()])) });
    }}>
      <p className="small muted">{s ? <>Runs <code>{s.cron}</code> on {rigs.find((r) => r.id === s.rigId)?.name ?? s.rigId}.</> : "Not scheduled."}</p>
      <label className="field">
        <span className="legend">Cron (UTC)</span>
        <input value={cron} onChange={(e) => setCron(e.target.value)} placeholder="0 7 * * 1-5" className="mono"
          aria-invalid={cron !== "" && !cronOk} aria-describedby="cron-help" />
      </label>
      <span id="cron-help" className="small muted">Five fields: minute hour day month weekday. “0 7 * * 1-5” is 07:00 UTC on weekdays.</span>
      <label className="field">
        <span className="legend">Phone</span>
        <select value={rigId} onChange={(e) => setRigId(e.target.value)}>
          {rigs.length === 0 ? <option value="">No {recipe.platform === "ios" ? "iOS" : "Android"} phones</option> : null}
          {rigs.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
        </select>
      </label>
      {params.map((p) => (
        <ParamField key={p.name} param={p} value={values[p.name] ?? ""} onChange={(v) => setValues({ ...values, [p.name]: v })} />
      ))}
      <ErrorNote error={save.error} action="Saving the schedule" />
      <div className="actions">
        <SecondaryButton type="submit" disabled={!complete || save.isPending}>Save schedule</SecondaryButton>
        {s ? (
          <SecondaryButton disabled={save.isPending}
            onClick={() => save.mutate({ cron: null, rigId: s.rigId, params: {} }, { onSuccess: () => setCron("") })}>
            Remove schedule
          </SecondaryButton>
        ) : null}
      </div>
    </Card>
  );
}
