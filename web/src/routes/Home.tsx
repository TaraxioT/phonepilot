// "/": the first-run card when there are no phones; otherwise the last phone you opened (on a wide window) or the
// phone list itself (compact: the sidebar is the home list).
import { Plus } from "lucide-react";
import { Navigate } from "react-router";
import { usePhones } from "../api";
import { useCompact, useShell } from "../components/AppShell";
import { Button, Card, PhoneGlyph } from "../components/ui";
import { errorText } from "../errors";
import { getLastPhone } from "../prefs";

export function Home() {
  const phones = usePhones();
  const shell = useShell();
  const compact = useCompact();
  if (phones.error) return <div className="center-pane"><p className="inline-error" role="alert">{errorText(phones.error)}</p></div>;
  if (!phones.data) return <div className="center-pane" aria-busy="true" />;
  const list = phones.data.phones;
  if (list.length === 0) {
    return (
      <div className="center-pane">
        <Card className="first-run">
          <span className="first-run-glyph"><PhoneGlyph platform="android" size={48} /></span>
          <h1 className="display">Add your first phone</h1>
          <p className="lede">Scan a code with the phone's camera. It takes about a minute.</p>
          <Button kind="primary" size="lg" icon={<Plus size={20} />} onClick={shell.addPhone}>Add phone</Button>
        </Card>
      </div>
    );
  }
  if (compact) return null;
  const last = getLastPhone();
  const target = list.find((p) => p.id === last) ?? list[0]!;
  return <Navigate to={`/phones/${encodeURIComponent(target.id)}`} replace />;
}

export function NotFound() {
  return (
    <div className="center-pane">
      <Card className="first-run">
        <h1 className="title">Nothing here</h1>
        <Button kind="secondary" to="/">Back to your phones</Button>
      </Card>
    </div>
  );
}
