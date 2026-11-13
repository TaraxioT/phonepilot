import type { RecipeDraft, RecipeVersion, Rig } from "@esp-auto/contracts";
import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { usePromote, useRecipe, useRigs, useRunRecipe, useSaveRecipe, useWebhookToken } from "../api";
import { ErrorNote } from "../components/ErrorNote";
import { draftText, RecipeEditor, StepList } from "../components/RecipeEditor";
import { type Param, ParamField, paramList } from "../components/ParamField";
import { ScheduleForm } from "../components/ScheduleForm";
import { formatAgo } from "../format";

const STATUS_LABEL = { draft: "Draft", active: "Active", retired: "Retired" } as const;
const TEMPLATE: RecipeDraft = { name: "New routine", platform: "ios", params: {}, steps: [{ op: "system", action: "home" }] };

const toDraft = (v: RecipeVersion): RecipeDraft => {
  const { id: _id, version: _v, ...draft } = v.recipe;
  return draft;
};

export function NewRecipe() {
  const save = useSaveRecipe(null);
  const navigate = useNavigate();
  return (
    <section className="stack">
      <header className="page-head">
        <div>
          <p className="legend"><Link to="/recipes">Routines</Link> / New</p>
          <h1>New routine</h1>
        </div>
      </header>
      <section className="panel">
        <RecipeEditor initial={draftText(TEMPLATE)} saveLabel="Save routine" pending={save.isPending} error={save.error}
          onSave={(d) => save.mutate(d, { onSuccess: (r) => navigate(`/recipes/${encodeURIComponent(r.recipeId)}`) })} />
      </section>
    </section>
  );
}

export function Recipe() {
  const id = useParams().id!;
  const detail = useRecipe(id);
  const rigs = useRigs();
  const [selected, setSelected] = useState<number | null>(null);
  const [editing, setEditing] = useState(false);
  const [running, setRunning] = useState(false);
  const promote = usePromote(id);
  const save = useSaveRecipe(id);

  if (detail.error) return <ErrorNote error={detail.error} action="Loading the routine" />;
  if (!detail.data) return <p className="muted">Loading…</p>;
  const { recipe, versions } = detail.data;
  const sorted = [...versions].sort((a, b) => b.version - a.version);
  const active = sorted.find((v) => v.status === "active");
  const shown = sorted.find((v) => v.version === selected) ?? active ?? sorted[0]!;
  const matching: Rig[] = (rigs.data?.rigs ?? []).filter((r) => r.platform === recipe.platform);
  const params = paramList(active?.recipe.params ?? shown.recipe.params);

  return (
    <section className="stack recipe-page">
      <header className="page-head">
        <div>
          <p className="legend"><Link to="/recipes">Routines</Link> / {recipe.platform === "ios" ? "iOS" : "Android"}</p>
          <h1>{recipe.name}</h1>
        </div>
        <div className="row">
          <button type="button" className="btn" onClick={() => setRunning(true)} disabled={running}>Run…</button>
          <button type="button" className="btn-quiet" onClick={() => setEditing(true)} disabled={editing}>Edit</button>
        </div>
      </header>

      {running ? (
        <RunDialog recipeId={id} name={recipe.name} version={recipe.activeVersion} params={params} rigs={matching} onClose={() => setRunning(false)} />
      ) : null}

      {editing ? (
        <section className="panel">
          <h2 className="panel-title">New draft from v{shown.version}</h2>
          <RecipeEditor initial={draftText(toDraft(shown))} saveLabel="Save as new draft" pending={save.isPending} error={save.error}
            onCancel={() => setEditing(false)}
            onSave={(d) => save.mutate(d, { onSuccess: (r) => { setEditing(false); setSelected(r.version); } })} />
        </section>
      ) : null}

      <div className="recipe-layout">
        <section className="panel">
          <h2 className="panel-title">Versions</h2>
          <ErrorNote error={promote.error} action="Promoting" />
          <ul className="versions" aria-label="Versions">
            {sorted.map((v) => (
              <li key={v.version} aria-label={`Version ${v.version}`} data-selected={v.version === shown.version} className="version">
                <button type="button" className="version-pick" onClick={() => setSelected(v.version)} aria-pressed={v.version === shown.version}>
                  <span className="mono">v{v.version}</span>
                </button>
                <span className="version-status" data-status={v.status}>{STATUS_LABEL[v.status]}</span>
                {v.createdBy === "agent" ? <span className="agent-tag">Proposed by agent</span> : null}
                <span className="small muted">{formatAgo(v.createdAt)}</span>
                {v.status !== "active" ? (
                  <button type="button" className="btn-quiet btn-small version-promote" disabled={promote.isPending}
                    onClick={() => promote.mutate(v.version)} aria-label={`Promote v${v.version}`}>
                    Promote
                  </button>
                ) : null}
              </li>
            ))}
          </ul>
        </section>

        <section className="panel" aria-label={`Steps of v${shown.version}`}>
          <h2 className="panel-title">Steps · v{shown.version}</h2>
          {Object.keys(shown.recipe.params).length ? (
            <p className="small muted">Parameters: {Object.entries(shown.recipe.params).map(([k, p]) => (
              <span key={k}><code>{k}</code>{p.secret ? <span className="secret-tag">secret</span> : null}{p.description ? ` (${p.description})` : ""} </span>
            ))}</p>
          ) : null}
          <StepList steps={shown.recipe.steps} />
        </section>
      </div>

      <div className="recipe-layout">
        <ScheduleForm key={JSON.stringify(recipe.schedule)} recipe={recipe} rigs={matching} params={params} />
        <WebhookPanel recipeId={id} params={params} />
      </div>
    </section>
  );
}

function RunDialog(props: { recipeId: string; name: string; version: number | null; params: Param[]; rigs: Rig[]; onClose: () => void }) {
  const run = useRunRecipe(props.recipeId);
  const navigate = useNavigate();
  const [rigId, setRigId] = useState(props.rigs.length === 1 ? props.rigs[0]!.id : "");
  const [values, setValues] = useState<Record<string, string>>({});
  const complete = !!rigId && props.version !== null && props.params.every((p) => values[p.name]?.trim());
  return (
    <section className="panel dialog" role="dialog" aria-label={`Run ${props.name}`}>
      <form className="form" onSubmit={(e) => {
        e.preventDefault();
        if (!complete) return;
        run.mutate({ rigId, params: Object.fromEntries(props.params.map((p) => [p.name, values[p.name]!.trim()])) },
          { onSuccess: ({ runId }) => navigate(`/runs/${encodeURIComponent(runId)}`) });
      }}>
        <h2 className="panel-title">Run {props.name}</h2>
        {props.version === null ? <p className="warn-text">No version is active. Promote one first.</p> : null}
        <label className="field">
          <span className="legend">Phone</span>
          <select value={rigId} onChange={(e) => setRigId(e.target.value)} required>
            <option value="" disabled>Choose a phone</option>
            {props.rigs.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
          </select>
        </label>
        {props.params.map((p) => (
          <ParamField key={p.name} param={p} value={values[p.name] ?? ""} onChange={(v) => setValues({ ...values, [p.name]: v })} required />
        ))}
        <ErrorNote error={run.error} action="Starting the routine" />
        <div className="row">
          <button type="submit" className="btn" disabled={!complete || run.isPending}>Run v{props.version ?? "?"}</button>
          <button type="button" className="btn-quiet" onClick={props.onClose}>Cancel</button>
        </div>
      </form>
    </section>
  );
}

function WebhookPanel({ recipeId, params }: { recipeId: string; params: Param[] }) {
  const create = useWebhookToken(recipeId);
  const origin = typeof location === "undefined" ? "" : location.origin;
  const body = JSON.stringify({ params: Object.fromEntries(params.map((p) => [p.name, "…"])) });
  return (
    <section className="panel stack" aria-label="Webhook">
      <h2 className="panel-title">Webhook</h2>
      {create.data ? (
        <section className="reveal stack" role="region" aria-label="Webhook token">
          <p className="warn-text">Shown once. Only its hash is stored.</p>
          <div className="secret">
            <code aria-label="Token" className="secret-value">{create.data.token}</code>
          </div>
          <pre className="code small">{`curl -X POST ${origin}/hooks/recipes/${recipeId}/run \\\n  -H "Authorization: Bearer ${create.data.token}" \\\n  -H "content-type: application/json" \\\n  -d '${body}'`}</pre>
          <button type="button" className="btn" onClick={() => create.reset()}>I saved it</button>
        </section>
      ) : (
        <>
          <p className="small muted">Start this routine from another service with a POST. Creating a token replaces any earlier one.</p>
          <ErrorNote error={create.error} action="Creating the token" />
          <div className="row">
            <button type="button" className="btn-quiet" onClick={() => create.mutate()} disabled={create.isPending}>Create webhook token</button>
          </div>
        </>
      )}
    </section>
  );
}
