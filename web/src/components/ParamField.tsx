import type { Recipe } from "@phonepilot/contracts";
import { useId, useState } from "react";
import { Button } from "./ui";

/** One declared recipe parameter. Secret ones are typed into a password input and masked in the repair prompt. */
export type Param = { name: string; secret: boolean; description?: string };

export const paramList = (params: Recipe["params"]): Param[] =>
  Object.entries(params).map(([name, p]) => ({ name, secret: p.secret, description: p.description }));

/** A labelled input for a recipe parameter: password-style with a Show toggle when the param is secret. */
export function ParamField({ param, value, onChange, required }: { param: Param; value: string; onChange: (v: string) => void; required?: boolean }) {
  const id = useId();
  const [shown, setShown] = useState(false);
  const hint = param.description || param.secret;
  return (
    <div className="field">
      <span className="param-head">
        <label htmlFor={id} className="label">{param.name}</label>
        {param.secret ? <span className="secret-tag">secret</span> : null}
      </span>
      <span className="param-input">
        <input id={id} value={value} onChange={(e) => onChange(e.target.value)} required={required}
          type={param.secret && !shown ? "password" : "text"} autoComplete={param.secret ? "off" : undefined}
          spellCheck={param.secret ? false : undefined} aria-describedby={hint ? `${id}-hint` : undefined} />
        {param.secret ? (
          <Button kind="secondary" size="sm" aria-label={`${shown ? "Hide" : "Show"} ${param.name}`}
            onClick={() => setShown(!shown)}>
            {shown ? "Hide" : "Show"}
          </Button>
        ) : null}
      </span>
      {hint ? (
        <span id={`${id}-hint`} className="small muted">
          {[param.description, param.secret ? "Hidden from the AI when it repairs the routine." : null].filter(Boolean).join(" · ")}
        </span>
      ) : null}
    </div>
  );
}
