import { useEffect, useState } from "react";

type InstallPrompt = Event & { prompt: () => Promise<void>; userChoice: Promise<{ outcome: "accepted" | "dismissed" }> };

/** Shows "Install" when the browser offers to install the site as an app (Chrome, Edge, Android). */
export function InstallButton() {
  const [offer, setOffer] = useState<InstallPrompt | null>(null);
  useEffect(() => {
    const onOffer = (e: Event) => {
      e.preventDefault();
      setOffer(e as InstallPrompt);
    };
    const onInstalled = () => setOffer(null);
    window.addEventListener("beforeinstallprompt", onOffer);
    window.addEventListener("appinstalled", onInstalled);
    return () => {
      window.removeEventListener("beforeinstallprompt", onOffer);
      window.removeEventListener("appinstalled", onInstalled);
    };
  }, []);
  if (!offer) return null;
  return (
    <button type="button" className="btn-quiet btn-small install" onClick={async () => {
      await offer.prompt();
      await offer.userChoice;
      setOffer(null);
    }}>
      Install app
    </button>
  );
}
