import { type Action, RecipeDraft } from "@esp-auto/contracts";
import { useMemo, useState } from "react";
import { describeAction } from "../timeline";
import { ErrorNote } from "./ErrorNote";

export type Problem = { path: string; message: string };

const TEXT_FIELDS: Partial<Record<Action["op"], string>> = { type: "text", tap_text: "text", expect: "text", open_app: "name", run_shortcut: "name" };

/** Parses editor text into a RecipeDraft, or the list of problems (zod issue paths, plus undeclared {{params}}). */
export function validateDraft(text: string): { draft: RecipeDraft; problems: [] } | { draft: null; problems: Problem[] } {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch (e) {
    return { draft: null, problems: [{ path: "(JSON)", message: e instanceof Error ? e.message : "not valid JSON" }] };
  }
  const parsed = RecipeDraft.safeParse(json);
  if (!parsed.success) {
    return { draft: null, problems: parsed.error.issues.map((i) => ({ path: i.path.length ? i.path.join(".") : "(root)", message: i.message })) };
  }
  const declared = new Set(Object.keys(parsed.data.params));
  const problems: Problem[] = [];
  parsed.data.steps.forEach((step, i) => {
    const field = TEXT_FIELDS[step.op];
    const value = field ? (step as Record<string, unknown>)[field] : undefined;
    if (typeof value !== "string") return;
    for (const [, name] of value.matchAll(/\{\{\s*([a-z][a-z0-9_]*)\s*\}\}/g)) {
      if (!declared.has(name!)) problems.push({ path: `steps.${i}.${field}`, message: `uses {{${name}}} but params has no "${name}"` });
    }
  });
  return problems.length ? { draft: null, problems } : { draft: parsed.data, problems: [] };
}

export function draftText(draft: RecipeDraft): string {
  return JSON.stringify(draft, null, 2);
}

/** JSON editor validated on every keystroke against the RecipeDraft contract. */
export function RecipeEditor(props: { initial: string; saveLabel: string; pending: boolean; error: unknown; onSave: (d: RecipeDraft) => void; onCancel?: () => void }) {
  const [text, setText] = useState(props.initial);
  const result = useMemo(() => validateDraft(text), [text]);
  return (
    <form className="editor" onSubmit={(e) => { e.preventDefault(); if (result.draft) props.onSave(result.draft); }}>
      <div className="editor-grid">
        <label className="field editor-field">
          <span className="legend">Routine JSON</span>
          <textarea className="code" value={text} onChange={(e) => setText(e.target.value)} spellCheck={false} rows={18}
            aria-invalid={result.problems.length > 0} aria-describedby="recipe-problems" />
        </label>
        <div className="editor-side" id="recipe-problems">
          {result.problems.length ? (
            <>
              <p className="legend">Problems</p>
              <ul className="problems" aria-label="Problems">
                {result.problems.map((p, i) => (
                  <li key={i}><code className="error-code">{p.path}</code> {p.message}</li>
                ))}
              </ul>
            </>
          ) : result.draft ? (
            <>
              <ParamToggles draft={result.draft} onChange={(d) => setText(draftText(d))} />
              <p className="legend">Steps</p>
              <StepList steps={result.draft.steps} />
            </>
          ) : null}
        </div>
      </div>
      <ErrorNote error={props.error} action="Saving" />
      <div className="row">
        <button type="submit" className="btn" disabled={!result.draft || props.pending}>{props.saveLabel}</button>
        {props.onCancel ? <button type="button" className="btn-quiet" onClick={props.onCancel}>Cancel</button> : null}
      </div>
    </form>
  );
}

/** Steps as a numbered list: order is what replay follows. */
export function StepList({ steps }: { steps: Action[] }) {
  return (
    <ol className="steps">
      {steps.map((s, i) => (
        <li key={i} data-op={s.op}>
          <span className="tl-op mono">{s.op}</span> {describeAction(s)}
          {s.op === "tap_text" && s.approve ? <span className="needs-ok">needs approval</span> : null}
        </li>
      ))}
    </ol>
  );
}

/** Declared params with a Secret switch each; flipping one rewrites the JSON. */
function ParamToggles({ draft, onChange }: { draft: RecipeDraft; onChange: (d: RecipeDraft) => void }) {
  const entries = Object.entries(draft.params);
  if (!entries.length) return null;
  return (
    <>
      <p className="legend">Parameters</p>
      <ul className="param-toggles" aria-label="Parameters">
        {entries.map(([name, p]) => (
          <li key={name}>
            <code>{name}</code>
            <label className="check small">
              <input type="checkbox" checked={p.secret} aria-label={`${name} is secret`}
                onChange={(e) => onChange({ ...draft, params: { ...draft.params, [name]: { ...p, secret: e.target.checked } } })} />
              Secret
            </label>
          </li>
        ))}
      </ul>
    </>
  );
}
