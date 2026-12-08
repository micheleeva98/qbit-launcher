import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import MiniView from "./MiniView";
import { api } from "./api";
import { setUiLang } from "./i18n";

const mini = window.location.hash === "#mini";
if (mini) {
  document.body.classList.add("mini-body");
  api.loadSettings().then((s) => setUiLang(s.uiLanguage ?? "")).catch(() => {});
}

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>{mini ? <MiniView /> : <App />}</React.StrictMode>,
);
