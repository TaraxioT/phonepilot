// The large view (/phones/:phoneId/screen): the phone's live screen as big as the window allows, its buttons beside
// it, and Leave it at home under them. The same RemoteScreen as the side panel, sharing its frame loop. Opening it on a
// phone that is asleep, locked or offline wakes it once by itself. Esc gives the keyboard back first, then closes.
import { ChevronLeft } from "lucide-react";
import { useEffect } from "react";
import { Navigate, useNavigate, useParams } from "react-router";
import { usePhones } from "../api";
import { HomeCard } from "../components/HomeCard";
import { RemoteScreen } from "../components/RemoteScreen";
import { sheetOpen } from "../components/Sheet";
import { Button, StatusDot } from "../components/ui";
import { setViewing } from "../live";
import { dotState, headerLine } from "../phones";

export function ControlView() {
  const phoneId = useParams().phoneId!;
  const phones = usePhones();
  const navigate = useNavigate();
  const phone = phones.data?.phones.find((p) => p.id === phoneId);
  const back = `/phones/${encodeURIComponent(phoneId)}`;

  useEffect(() => {
    setViewing(phoneId);
    return () => setViewing(null);
  }, [phoneId]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || sheetOpen()) return;
      const active = document.activeElement;
      if (active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement) return;
      navigate(back);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [navigate, back]);

  if (phones.isSuccess && !phone) return <Navigate to="/" replace />;
  if (!phone) return <div className="control-view loading" aria-busy="true" />;
  return (
    <section className="control-view" aria-label={`${phone.name}'s screen, large`}>
      <header className="convo-head">
        <Button kind="icon" size="sm" aria-label="Back to the conversation" title="Back to the conversation (Esc)" onClick={() => navigate(back)}
          icon={<ChevronLeft size={20} />} />
        <div className="convo-title">
          <h1 className="title">{phone.name}</h1>
          <p className="convo-status"><StatusDot state={dotState(phone)} large />{headerLine(phone)}</p>
        </div>
      </header>
      <div className="control-body">
        <RemoteScreen key={phone.id} phone={phone} large autoWake />
        {phone.clicker.state !== "none" ? <div className="control-home"><HomeCard phone={phone} /></div> : null}
      </div>
    </section>
  );
}
