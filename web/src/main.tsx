import "@fontsource/big-shoulders-display/800";
import "@fontsource/schibsted-grotesk/400";
import "@fontsource/schibsted-grotesk/600";
import "@fontsource/martian-mono/400";
import "./styles.css";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router";
import { AppRoutes } from "./App";

const queryClient = new QueryClient({
  defaultOptions: { queries: { staleTime: 5_000, refetchOnWindowFocus: true, retry: 1 } },
});

// Dev server only (off with VITE_MOCKS=0, e.g. when proxying to `wrangler dev`). Production builds drop this branch.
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
