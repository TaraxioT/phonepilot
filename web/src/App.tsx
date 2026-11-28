import { Navigate, Route, Routes, useParams } from "react-router";
import { AppShell } from "./components/AppShell";
import { ControlView } from "./routes/ControlView";
import { History } from "./routes/History";
import { Home, NotFound } from "./routes/Home";
import { Pair } from "./routes/Pair";
import { PhoneView } from "./routes/PhoneView";
import { NewRoutine, Routine, Routines } from "./routes/Routines";
import { Settings } from "./routes/Settings";
import { Task } from "./routes/Task";

/** Old links (rig pages, /runs, /recipes) land on their new place. */
function Redirect({ to }: { to: (p: Record<string, string | undefined>) => string }) {
  return <Navigate to={to(useParams())} replace />;
}

export function AppRoutes() {
  return (
    <Routes>
      {/* Public (outside Access): no API calls, no app chrome. */}
      <Route path="pair" element={<Pair />} />
      <Route element={<AppShell />}>
        <Route index element={<Home />} />
        <Route path="phones/:phoneId" element={<PhoneView />} />
        <Route path="phones/:phoneId/screen" element={<ControlView />} />
        <Route path="routines" element={<Routines />} />
        <Route path="routines/new" element={<NewRoutine />} />
        <Route path="routines/:id" element={<Routine />} />
        <Route path="history" element={<History />} />
        <Route path="tasks/:runId" element={<Task />} />
        <Route path="settings" element={<Settings />} />
        <Route path="rigs" element={<Navigate to="/" replace />} />
        <Route path="rigs/:rigId" element={<Navigate to="/" replace />} />
        <Route path="runs" element={<Navigate to="/history" replace />} />
        <Route path="runs/new" element={<Navigate to="/" replace />} />
        <Route path="runs/:runId" element={<Redirect to={(p) => `/tasks/${encodeURIComponent(p.runId!)}`} />} />
        <Route path="recipes" element={<Navigate to="/routines" replace />} />
        <Route path="recipes/new" element={<Navigate to="/routines/new" replace />} />
        <Route path="recipes/:id" element={<Redirect to={(p) => `/routines/${encodeURIComponent(p.id!)}`} />} />
        <Route path="approvals" element={<Navigate to="/" replace />} />
        <Route path="*" element={<NotFound />} />
      </Route>
    </Routes>
  );
}
