import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import "./App.css";
import "./device-layout.css";
import { initializeDeviceProfile } from "./lib/deviceProfile";

// Apply the selected profile before the first application render.
void initializeDeviceProfile().then(() => {
  ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
    <React.StrictMode>
      <App />
    </React.StrictMode>,
  );
});
