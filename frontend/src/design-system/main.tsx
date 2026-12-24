import "../theme/fonts";
import React from "react";
import ReactDOM from "react-dom/client";
import "../styles/theme.css";
import { Gallery } from "./Gallery";
import { prepareTheme } from "../theme/store";

// The design system's reference page, served by the dev server at /design-system.html.
// It is not part of the production build.
void prepareTheme().then(() => {
  ReactDOM.createRoot(document.getElementById("root")!).render(
    <React.StrictMode>
      <Gallery />
    </React.StrictMode>
  );
});
