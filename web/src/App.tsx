import { Route, Routes } from "react-router";
import { Shell } from "./components/Shell";
import { Approvals } from "./routes/Approvals";
import { NewRun } from "./routes/NewRun";
import { Rig } from "./routes/Rig";
import { Run } from "./routes/Run";
import { Rigs } from "./routes/Rigs";

export function AppRoutes() {
  return (
    <Routes>
      <Route element={<Shell />}>
        <Route index element={<Rigs />} />
        <Route path="rigs/:rigId" element={<Rig />} />
        <Route path="runs/new" element={<NewRun />} />
        <Route path="runs/:runId" element={<Run />} />
        <Route path="approvals" element={<Approvals />} />
        <Route path="*" element={<p className="empty">Nothing here.</p>} />
      </Route>
    </Routes>
  );
}
