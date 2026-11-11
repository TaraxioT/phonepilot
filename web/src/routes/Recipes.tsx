import { Link } from "react-router";
import { useRecipes, useRigs } from "../api";
import { ErrorNote } from "../components/ErrorNote";

export function Recipes() {
  const recipes = useRecipes();
  const rigs = useRigs();
  const rigName = (id: string) => rigs.data?.rigs.find((r) => r.id === id)?.name ?? id;
  return (
    <section className="stack">
      <header className="page-head">
        <div>
          <p className="legend">Replays without the agent</p>
          <h1>Recipes</h1>
        </div>
        <Link to="/recipes/new" className="btn">New recipe</Link>
      </header>
      <ErrorNote error={recipes.error} action="Loading recipes" />
      {recipes.data?.recipes.length === 0 ? (
        <p className="empty">No recipes yet. Run a task with the agent and it can save one, or write one by hand.</p>
      ) : null}
      <ul className="recipe-list">
        {recipes.data?.recipes.map((r) => (
          <li key={r.id}>
            <article aria-label={r.name}>
              <Link to={`/recipes/${encodeURIComponent(r.id)}`} className="recipe-row">
                <span className="platform">{r.platform === "ios" ? "iOS" : "Android"}</span>
                <span className="recipe-name">{r.name}</span>
                <span className="recipe-ver mono small">
                  {r.activeVersion ? `v${r.activeVersion} active` : "no active version"}
                  {r.latestVersion !== r.activeVersion ? ` · v${r.latestVersion} draft` : ""}
                </span>
                <span className="small muted">
                  {r.schedule ? <><code>{r.schedule.cron}</code> on {rigName(r.schedule.rigId)}</> : "Not scheduled"}
                </span>
              </Link>
            </article>
          </li>
        ))}
      </ul>
    </section>
  );
}
