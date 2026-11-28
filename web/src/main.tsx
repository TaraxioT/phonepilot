import "@fontsource-variable/archivo/wdth.css";
import "@fontsource-variable/atkinson-hyperlegible-next";
import "@fontsource/jetbrains-mono/500.css";
import "./styles.css";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router";
import { AppRoutes } from "./App";
import { applyTheme } from "./prefs";

applyTheme();

const queryClient = new QueryClient({
  defaultOptions: { queries: { staleTime: 5_000, refetchOnWindowFocus: true, retry: 1 } },
});

// Dev server only. VITE_MOCKS=0 turns it off, and the dev server then proxies /api to `wrangler dev` on :8787
// (vite.config.ts). Production builds drop this branch, and with it the simulator and its panel.
if (import.meta.env.DEV && import.meta.env.VITE_MOCKS !== "0") {
  const { enableMocks } = await import("./mocks/browser");
  await enableMocks();
}
createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <AppRoutes />
      </BrowserRouter>
    </QueryClientProvider>
  </StrictMode>,
);
