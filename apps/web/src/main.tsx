import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./app/App";
import { rootOptions } from "./app/rootOptions";
import { defaultApp } from "./firebase/apps";
import { captureBoot, reloadOnRejoinLink } from "./session/boot";
import "./styles/index.css";

// Boot (LLD 7 section 2.4), in this order: capture or drop the #k fragment before anything else runs, create the default
// app (App Check first), then render. Named per-game apps are created on demand by the session (firebase/apps.ts).
captureBoot(window.location, window.history);
reloadOnRejoinLink(window);
defaultApp();

const root = document.getElementById("root");
if (!root) throw new Error("index.html has no #root element");
createRoot(root, rootOptions).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
