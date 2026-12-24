import "./theme/fonts";
import { CSPProvider } from "@base-ui/react/csp-provider";
import React from "react";
import ReactDOM from "react-dom/client";
import { App } from "./App";
import "./styles/theme.css";
import { prepareTheme } from "./theme/store";

const render = () =>
  ReactDOM.createRoot(document.getElementById("root")!).render(
    <React.StrictMode>
      {/* The server's security rules block inline styles; theme.css has the one Base UI would add. */}
      <CSPProvider disableStyleElements>
        <App />
      </CSPProvider>
    </React.StrictMode>
  );

void prepareTheme().then(render);
