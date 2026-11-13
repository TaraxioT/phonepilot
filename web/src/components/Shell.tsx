import { NavLink, Outlet } from "react-router";
import { useApprovals } from "../api";
import { ApprovalWatcher } from "./ApprovalWatcher";
import { InstallButton } from "./InstallButton";

export function Shell() {
  const pending = useApprovals("pending");
  const count = pending.data?.approvals.length ?? 0;
  return (
    <div className="shell">
      <ApprovalWatcher />
      <header className="topbar">
        <NavLink to="/" className="wordmark" aria-label="esp-auto home">
          <img className="wordmark-mark" src="/favicon.svg" alt="" width={24} height={24} /><span className="wordmark-text">esp-auto</span>
        </NavLink>
        <nav className="nav" aria-label="Main">
          <NavLink to="/" end>Task</NavLink>
          <NavLink to="/runs" end>History</NavLink>
          <NavLink to="/recipes">Routines</NavLink>
          <NavLink to="/rigs" end>Phones</NavLink>
          {count > 0 ? (
            <NavLink to="/approvals" className="nav-approvals" aria-label={`Approvals, ${count} waiting`}>
              <span className="count" aria-hidden>{count}</span>
              <span className="nav-approvals-word">Approve</span>
            </NavLink>
          ) : null}
        </nav>
        <InstallButton />
      </header>
      <main className="page">
        <Outlet />
      </main>
    </div>
  );
}
