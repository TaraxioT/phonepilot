import { NavLink, Outlet } from "react-router";
import { useApprovals } from "../api";
import { ApprovalWatcher } from "./ApprovalWatcher";

export function Shell() {
  const pending = useApprovals("pending");
  const count = pending.data?.approvals.length ?? 0;
  return (
    <div className="shell">
      <ApprovalWatcher />
      <header className="topbar">
        <NavLink to="/" className="wordmark" aria-label="esp-auto home">
          <img className="wordmark-mark" src="/favicon.svg" alt="" width={24} height={24} />esp-auto
        </NavLink>
        <nav className="nav" aria-label="Main">
          <NavLink to="/" end>Rigs</NavLink>
          <NavLink to="/approvals" className="nav-approvals">
            Approvals
            {count > 0 ? <span className="count" aria-label={`${count} waiting`}>{count}</span> : null}
          </NavLink>
          <NavLink to="/recipes">Recipes</NavLink>
        </nav>
      </header>
      <main className="page">
        <Outlet />
      </main>
    </div>
  );
}
