import { NavLink, Outlet } from "react-router";
import { InstallButton } from "./InstallButton";

export function Shell() {
  return (
    <div className="shell">
      <header className="topbar">
        <div className="topbar-inner">
          <NavLink to="/" className="wordmark" aria-label="esp-auto home">
            <img className="wordmark-mark" src="/favicon.svg" alt="" width={28} height={28} /><span className="wordmark-text">esp-auto</span>
          </NavLink>
          <nav className="nav" aria-label="Main">
            <NavLink to="/" end>Task</NavLink>
            <NavLink to="/runs" end>History</NavLink>
            <NavLink to="/recipes">Routines</NavLink>
            <NavLink to="/rigs" end>Phones</NavLink>
          </nav>
          <InstallButton />
        </div>
      </header>
      <div className="ruler" aria-hidden />
      <main className="page">
        <Outlet />
      </main>
    </div>
  );
}
