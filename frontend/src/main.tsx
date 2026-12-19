import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { ThemeProvider } from "@openuidev/react-ui";
import "@openuidev/react-ui/index.css";
import "./styles/tokens.css";
import "./styles/base.css";
import "./styles/workbench.css";
import { App } from "./App";

const rootEl = document.getElementById("root");
if (!rootEl) {
  throw new Error("Missing #root mount element");
}

createRoot(rootEl).render(
  <StrictMode>
    <ThemeProvider mode="dark">
      <App />
    </ThemeProvider>
  </StrictMode>
);
