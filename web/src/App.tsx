import { Route, Routes } from "react-router";
import { Shell } from "./components/Shell";
import { Rig } from "./routes/Rig";
import { Rigs } from "./routes/Rigs";

export function AppRoutes() {
  return (
    <Routes>
      <Route element={<Shell />}>
        <Route index element={<Rigs />} />
        <Route path="rigs/:rigId" element={<Rig />} />
        <Route path="*" element={<p className="empty">Nothing here.</p>} />
      </Route>
    </Routes>
  );
}
