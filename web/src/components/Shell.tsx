import { NavLink, Outlet } from "react-router";
import { InstallButton } from "./InstallButton";

export function Shell() {
  return (
    <div className="shell">
      <header className="topbar">
        <NavLink to="/" className="wordmark" aria-label="esp-auto home">
          <img className="wordmark-mark" src="/favicon.svg" alt="" width={24} height={24} /><span className="wordmark-text">esp-auto</span>
        </NavLink>
        <nav className="nav" aria-label="Main">
          <NavLink to="/" end>Task</NavLink>
          <NavLink to="/runs" end>History</NavLink>
          <NavLink to="/recipes">Routines</NavLink>
          <NavLink to="/rigs" end>Phones</NavLink>
        </nav>
        <InstallButton />
      </header>
      <main className="page">
        <Outlet />
      </main>
    </div>
  );
}
