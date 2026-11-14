// The header of a page in the main pane (Routines, History, Settings, a task): a back button on compact windows, the
// title, and optional actions.
import { ChevronLeft } from "lucide-react";
import type { ReactNode } from "react";
import { useNavigate } from "react-router";
import { useCompact } from "./AppShell";
import { Button } from "./ui";

export function PageHead({ title, sub, actions, back = "/" }: { title: ReactNode; sub?: ReactNode; actions?: ReactNode; back?: string }) {
  const compact = useCompact();
  const navigate = useNavigate();
  return (
    <header className="page-head">
      {compact ? <Button kind="icon" size="sm" aria-label="Back" onClick={() => navigate(back)} icon={<ChevronLeft size={20} />} /> : null}
      <div className="page-title">
        {sub ? <p className="label">{sub}</p> : null}
        <h1 className="title">{title}</h1>
      </div>
      {actions ? <div className="page-actions">{actions}</div> : null}
    </header>
  );
}
