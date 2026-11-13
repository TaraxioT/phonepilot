import { Navigate, Route, Routes } from "react-router";
import { Shell } from "./components/Shell";
import { History } from "./routes/History";
import { Home } from "./routes/Home";
import { NewRun } from "./routes/NewRun";
import { Pair } from "./routes/Pair";
import { NewRecipe, Recipe } from "./routes/Recipe";
import { Recipes } from "./routes/Recipes";
import { Rig } from "./routes/Rig";
import { Run } from "./routes/Run";
import { Rigs } from "./routes/Rigs";

export function AppRoutes() {
  return (
    <Routes>
      {/* Public (outside Access): no API calls, no Shell nav to pages a stranger can't open. */}
      <Route path="pair" element={<Pair />} />
      <Route element={<Shell />}>
        <Route index element={<Home />} />
        <Route path="rigs" element={<Rigs />} />
        <Route path="runs" element={<History />} />
        <Route path="rigs/:rigId" element={<Rig />} />
        <Route path="runs/new" element={<NewRun />} />
        <Route path="runs/:runId" element={<Run />} />
        {/* Approvals are gone: tasks run straight through. Old links land on the task page. */}
        <Route path="approvals" element={<Navigate to="/" replace />} />
        <Route path="recipes" element={<Recipes />} />
        <Route path="recipes/new" element={<NewRecipe />} />
        <Route path="recipes/:id" element={<Recipe />} />
        <Route path="*" element={<p className="empty">Nothing here.</p>} />
      </Route>
    </Routes>
  );
}
