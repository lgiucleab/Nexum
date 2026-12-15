/**
 * Phone app entry: reads the pairing key from the URL fragment (then removes
 * it from the address bar and history, so it isn't left on screen or shared
 * by accident), or the one stored on a previous visit, follows the phone's
 * light or dark setting, and mounts the app.
 */
import React from "react";
import ReactDOM from "react-dom/client";
import "../i18n";
import "@fontsource/instrument-sans/400.css";
import "@fontsource/instrument-sans/500.css";
import "@fontsource/instrument-sans/600.css";
import "@fontsource/jetbrains-mono/400.css";
import "./mobile.css";
import { App } from "./App";
import { relayConnector } from "./link";
import { keyFromFragment } from "./relay";

// The phone has no Settings page: the theme follows the system, live.
const light = window.matchMedia("(prefers-color-scheme: light)");
const applyScheme = () =>
  (document.documentElement.dataset.theme = light.matches ? "light" : "dark");
applyScheme();
light.addEventListener("change", applyScheme);

const relay = await keyFromFragment(location.hash);
if (location.hash) history.replaceState(null, "", location.pathname);

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <App connect={relay ? relayConnector(relay) : null} />
  </React.StrictMode>,
);
