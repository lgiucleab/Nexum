/**
 * Frontend entry point: loads the bundled fonts, global styles and i18n, then
 * mounts the React tree.
 */
import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import "./i18n";
import "@fontsource/instrument-sans/400.css";
import "@fontsource/instrument-sans/500.css";
import "@fontsource/instrument-sans/600.css";
import "@fontsource/instrument-sans/700.css";
import "@fontsource/jetbrains-mono/400.css";
import "./index.css";
import { applyTheme } from "./lib/theme";
import { blockNativeMenu } from "./lib/nativeMenu";

// Before the first render, so a light theme doesn't flash dark.
applyTheme();
blockNativeMenu();

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
