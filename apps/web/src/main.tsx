import "@fontsource-variable/plus-jakarta-sans";
import "@fontsource/mukta/400.css";
import "@fontsource/mukta/600.css";
import "@fontsource/mukta/700.css";
import "@fontsource/tiro-devanagari-hindi";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import App from "./App";
import "./index.css";
import "./store/theme";
import { ErrorBoundary, OfflineBanner } from "./components/Resilience";

createRoot(document.getElementById("root")!).render(
  <StrictMode><ErrorBoundary><OfflineBanner /><BrowserRouter><App /></BrowserRouter></ErrorBoundary></StrictMode>,
);
