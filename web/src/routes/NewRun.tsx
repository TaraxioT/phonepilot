import { useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import { useRigs, useStartRun } from "../api";
import { ErrorNote } from "../components/ErrorNote";
import { RunnerStatus } from "../components/RunnerStatus";
import { Card } from "../components/Card";
import { PrimaryButton } from "../components/PrimaryButton";
import { PhaseTag } from "../components/StatusBadge";

/** Prompt box that starts an agent run and goes to its timeline. With `rigId` the rig is fixed. */
export function NewRunForm({ rigId: fixedRig }: { rigId?: string }) {
  const rigs = useRigs();
  const [params] = useSearchParams();
  const [rigId, setRigId] = useState(fixedRig ?? params.get("rig") ?? "");
  const [prompt, setPrompt] = useState("");
  const start = useStartRun();
  const navigate = useNavigate();
  const chosen = rigs.data?.rigs.find((r) => r.id === rigId);

  return (
    <Card as="form" className="form new-run" aria-label="New run" title={fixedRig ? "New task" : undefined}
      onSubmit={(e) => {
        e.preventDefault();
        if (!rigId || !prompt.trim()) return;
        start.mutate({ rigId, prompt: prompt.trim() }, { onSuccess: ({ runId }) => navigate(`/runs/${encodeURIComponent(runId)}`) });
      }}>
      {fixedRig ? null : (
        <label className="field">
          <span className="legend">Phone</span>
          <select value={rigId} onChange={(e) => setRigId(e.target.value)} required>
            <option value="" disabled>Choose a phone</option>
            {rigs.data?.rigs.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
          </select>
        </label>
      )}
      <label className="field">
        <span className="legend">What should the phone do?</span>
        <textarea value={prompt} onChange={(e) => setPrompt(e.target.value)} rows={3} maxLength={4000} required
          placeholder="e.g. Set an alarm for 7:00 tomorrow" />
      </label>
      <RunnerStatus />
      <ErrorNote error={start.error} action="Sending the task" />
      <div className="actions">
        <PrimaryButton type="submit" disabled={start.isPending || !rigId || !prompt.trim()}>
          {start.isPending ? "Starting…" : "Send task"}
        </PrimaryButton>
        {chosen ? <PhaseTag status={chosen.status} /> : null}
      </div>
    </Card>
  );
}

export function NewRun() {
  return (
    <section className="stack narrow">
      <header className="page-head">
        <div>
          <p className="legend"><Link to="/rigs">Phones</Link> / New task</p>
          <h1>New task</h1>
        </div>
      </header>
      <NewRunForm />
    </section>
  );
}
