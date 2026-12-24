import React from "react";
import ReactDOM from "react-dom/client";
import PhoneApp from "./PhoneApp";
import { connectPhone } from "./phoneApi";
import "./phone.css";

connectPhone();
ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <PhoneApp />
  </React.StrictMode>,
);
