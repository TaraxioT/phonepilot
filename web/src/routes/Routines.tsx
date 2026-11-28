// Routines: saved tasks that replay without the AI. List, detail (versions, steps, run on a phone, schedule, webhook)
// and the editor.
import type { PhoneSummary, RecipeDraft, RecipeVersion } from "@phonepilot/contracts";
import { Play, Plus } from "lucide-react";
import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { usePhones, usePromote, useRecipe, useRecipes, useRunRecipe, useSaveRecipe, useWebhookToken } from "../api";
import { CopyButton } from "../components/CopyButton";
import { PageHead } from "../components/Page";
import { type Param, ParamField, paramList } from "../components/ParamField";
import { draftText, RecipeEditor, StepList } from "../components/RecipeEditor";
import { ScheduleForm } from "../components/ScheduleForm";
import { Sheet } from "../components/Sheet";
import { Button, Card } from "../components/ui";
import { errorText } from "../errors";
import { formatAgo } from "../format";

const VERSION_LABEL = { draft: "Draft", active: "In use", retired: "Retired" } as const;
const TEMPLATE: RecipeDraft = { name: "New routine", platform: "android", params: {}, steps: [{ op: "system", action: "home" }] };
const platformLabel = (p: "ios" | "android") => (p === "ios" ? "iPhone" : "Android");

const toDraft = (v: RecipeVersion): RecipeDraft => {
  const { id: _id, version: _v, ...draft } = v.recipe;
  return draft;
};

export function Routines() {
  const recipes = useRecipes();
  const phones = usePhones();
  const phoneName = (id: string | null | undefined) => phones.data?.phones.find((p) => p.id === id)?.name;
  return (
    <div className="page">
      <PageHead title="Routines" sub="Saved tasks that replay without the AI"
        actions={<Button kind="secondary" size="sm" to="/routines/new" icon={<Plus size={18} />}>New routine</Button>} />
      <div className="page-body">
        {recipes.error ? <p className="inline-error" role="alert">{errorText(recipes.error)}</p> : null}
        {recipes.data?.recipes.length === 0 ? (
          <p className="empty">No routines yet. When the AI finishes a task it can save it as a routine, or write one here.</p>
        ) : null}
        <ul className="routine-list" aria-label="Routines">
          {recipes.data?.recipes.map((r) => (
            <li key={r.id}>
              <Link to={`/routines/${encodeURIComponent(r.id)}`} className="routine-row" aria-label={r.name}>
                <span className="routine-name">{r.name}</span>
                <span className="routine-meta">
                  <span className="badge">{platformLabel(r.platform)}</span>
                  {r.activeVersion ? <span>Version {r.activeVersion}</span> : <span>No version in use</span>}
                  {r.schedule?.needsPhone ? <span className="badge" data-tone="warning">Needs a phone</span>
                    : r.schedule ? <span><code>{r.schedule.cron}</code> on {phoneName(r.schedule.phoneId) ?? "a phone"}</span>
                    : <span>Not scheduled</span>}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

export function NewRoutine() {
  const save = useSaveRecipe(null);
  const navigate = useNavigate();
  return (
    <div className="page">
      <PageHead title="New routine" sub="Routines" back="/routines" />
      <div className="page-body">
        <Card>
          <RecipeEditor initial={draftText(TEMPLATE)} saveLabel="Save routine" pending={save.isPending} error={save.error}
            onSave={(d) => save.mutate(d, { onSuccess: (r) => navigate(`/routines/${encodeURIComponent(r.recipeId)}`) })} />
        </Card>
      </div>
    </div>
  );
}

export function Routine() {
  const id = useParams().id!;
  const detail = useRecipe(id);
  const phones = usePhones();
  const [selected, setSelected] = useState<number | null>(null);
  const [editing, setEditing] = useState(false);
  const [running, setRunning] = useState(false);
  const promote = usePromote(id);
  const save = useSaveRecipe(id);

  if (detail.error) return <div className="page"><PageHead title="Routine" back="/routines" /><p className="inline-error" role="alert">{errorText(detail.error)}</p></div>;
  if (!detail.data) return <div className="page" aria-busy="true" />;
  const { recipe, versions } = detail.data;
  const sorted = [...versions].sort((a, b) => b.version - a.version);
  const active = sorted.find((v) => v.status === "active");
  const shown = sorted.find((v) => v.version === selected) ?? active ?? sorted[0]!;
  const matching: PhoneSummary[] = (phones.data?.phones ?? []).filter((p) => p.platform === recipe.platform);
  const params = paramList(active?.recipe.params ?? shown.recipe.params);

  return (
    <div className="page">
      <PageHead title={recipe.name} sub={`Routine · ${platformLabel(recipe.platform)}`} back="/routines" actions={
        <>
          <Button kind="primary" size="sm" icon={<Play size={16} />} onClick={() => setRunning(true)}>Run on a phone</Button>
          <Button kind="secondary" size="sm" onClick={() => setEditing(true)} disabled={editing}>Edit</Button>
        </>
      } />
      <div className="page-body stack">
        {running ? (
          <RunSheet recipeId={id} name={recipe.name} version={recipe.activeVersion} params={params} phones={matching}
            onClose={() => setRunning(false)} />
        ) : null}

        {editing ? (
          <Card label={`New draft from version ${shown.version}`}>
            <RecipeEditor initial={draftText(toDraft(shown))} saveLabel="Save as a new draft" pending={save.isPending} error={save.error}
              onCancel={() => setEditing(false)}
              onSave={(d) => save.mutate(d, { onSuccess: (r) => { setEditing(false); setSelected(r.version); } })} />
          </Card>
        ) : null}

        <div className="two-col">
          <Card label="Versions">
            {promote.error ? <p className="inline-error" role="alert">{errorText(promote.error)}</p> : null}
            <ul className="versions" aria-label="Versions">
              {sorted.map((v) => (
                <li key={v.version} aria-label={`Version ${v.version}`} data-selected={v.version === shown.version} className="version">
                  <button type="button" className="version-pick" onClick={() => setSelected(v.version)} aria-pressed={v.version === shown.version}>
                    Version {v.version}
                  </button>
                  <span className="badge" data-tone={v.status === "active" ? "success" : undefined}>{VERSION_LABEL[v.status]}</span>
                  {v.createdBy === "agent" ? <span className="small muted">Saved by the AI</span> : null}
                  <span className="small muted">{formatAgo(v.createdAt)}</span>
                  {v.status !== "active" ? (
                    <Button kind="ghost" size="sm" disabled={promote.isPending} onClick={() => promote.mutate(v.version)}
                      aria-label={`Use version ${v.version}`}>Use this version</Button>
                  ) : null}
                </li>
              ))}
            </ul>
          </Card>
          <Card label={`Steps · version ${shown.version}`} aria-label={`Steps of version ${shown.version}`}>
            {Object.keys(shown.recipe.params).length ? (
              <p className="muted">Asks for: {Object.entries(shown.recipe.params).map(([k, p]) => (
                <span key={k}><code>{k}</code>{p.secret ? " (secret)" : ""}{p.description ? ` (${p.description})` : ""} </span>
              ))}</p>
            ) : null}
            <StepList steps={shown.recipe.steps} />
          </Card>
        </div>

        <div className="two-col">
          <ScheduleForm key={JSON.stringify(recipe.schedule)} recipe={recipe} phones={matching} params={params} />
          <WebhookCard recipeId={id} params={params} />
        </div>
      </div>
    </div>
  );
}

function RunSheet(props: { recipeId: string; name: string; version: number | null; params: Param[]; phones: PhoneSummary[]; onClose: () => void }) {
  const run = useRunRecipe(props.recipeId);
  const navigate = useNavigate();
  const [phoneId, setPhoneId] = useState(props.phones.length === 1 ? props.phones[0]!.id : "");
  const [values, setValues] = useState<Record<string, string>>({});
  const complete = !!phoneId && props.version !== null && props.params.every((p) => values[p.name]?.trim());
  return (
    <Sheet title={`Run ${props.name}`} onClose={props.onClose}>
      <form className="form" onSubmit={(e) => {
        e.preventDefault();
        if (!complete) return;
        run.mutate({ phoneId, params: Object.fromEntries(props.params.map((p) => [p.name, values[p.name]!.trim()])) },
          { onSuccess: () => navigate(`/phones/${encodeURIComponent(phoneId)}`) });
      }}>
        {props.version === null ? <p className="note" data-tone="warning">No version is in use. Pick one under Versions first.</p> : null}
        <label className="field">
          <span className="label">Phone</span>
          <select value={phoneId} onChange={(e) => setPhoneId(e.target.value)} required aria-label="Phone">
            <option value="" disabled>{props.phones.length ? "Choose a phone" : "No phone of this kind yet"}</option>
            {props.phones.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </label>
        {props.params.map((p) => (
          <ParamField key={p.name} param={p} value={values[p.name] ?? ""} onChange={(v) => setValues({ ...values, [p.name]: v })} required />
        ))}
        {run.error ? <p className="inline-error" role="alert">{errorText(run.error)}</p> : null}
        <div className="card-actions">
          <Button kind="primary" type="submit" disabled={!complete} busy={run.isPending}>Run</Button>
          <Button kind="secondary" onClick={props.onClose}>Cancel</Button>
        </div>
      </form>
    </Sheet>
  );
}

function WebhookCard({ recipeId, params }: { recipeId: string; params: Param[] }) {
  const create = useWebhookToken(recipeId);
  const origin = typeof location === "undefined" ? "" : location.origin;
  const body = JSON.stringify({ params: Object.fromEntries(params.map((p) => [p.name, "…"])) });
  return (
    <Card label="Start from another app" aria-label="Webhook">
      {create.data ? (
        <section className="stack" role="region" aria-label="Webhook key">
          <p className="note" data-tone="warning">Shown once. Copy it now.</p>
          <div className="secret-line">
            <code aria-label="Key" className="secret-value">{create.data.token}</code>
            <CopyButton value={create.data.token} label="Copy key" />
          </div>
          <pre className="code">{`curl -X POST ${origin}/hooks/recipes/${recipeId}/run \\\n  -H "Authorization: Bearer ${create.data.token}" \\\n  -H "content-type: application/json" \\\n  -d '${body}'`}</pre>
          <div className="card-actions"><Button kind="secondary" size="sm" onClick={() => create.reset()}>I saved it</Button></div>
        </section>
      ) : (
        <>
          <p className="muted">Another app or service can start this routine with a web request. A new key replaces the old one.</p>
          {create.error ? <p className="inline-error" role="alert">{errorText(create.error)}</p> : null}
          <div className="card-actions">
            <Button kind="secondary" size="sm" onClick={() => create.mutate()} busy={create.isPending}>Create a webhook key</Button>
          </div>
        </>
      )}
    </Card>
  );
}
