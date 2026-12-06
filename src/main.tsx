import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import {
  applyResolvedTheme,
  loadThemePreference,
  resolveTheme,
} from "./theme";

// Apply before first paint to avoid a light→dark flash.
applyResolvedTheme(resolveTheme(loadThemePreference()));

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
