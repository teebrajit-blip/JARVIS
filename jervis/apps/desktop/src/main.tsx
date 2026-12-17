import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import { AssistantOverlay } from "./components/AssistantOverlay";
import { currentWindowLabel } from "./lib/desktop";
import "katex/dist/katex.min.css";
import "./index.css";

// The shell loads the same bundle for both windows. The label decides which
// surface renders: the full creation workspace or the compact assistant.
const isAssistant = currentWindowLabel() === "assistant";
if (isAssistant) document.body.classList.add("jv-assistant");

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>{isAssistant ? <AssistantOverlay /> : <App />}</React.StrictMode>,
);
