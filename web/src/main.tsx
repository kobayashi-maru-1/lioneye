// Step 1 prototype: in the exe's hidden engine view, the socket goes over WebView2's
// message channel (does nothing elsewhere). Before anything opens one.
import "./proto/engine-bridge";
// First: notes whether storage was empty before anything writes to it.
import "./state/saved-state";
// Step 1 prototype: the engine view's sign-in (does nothing elsewhere).
import "./proto/engine-auth";
import { App } from "./containers";
import "./index.css";
import React, { Suspense } from "react";
import ReactDOM from "react-dom/client";
import { HashRouter } from "react-router-dom";

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <HashRouter>
      <Suspense>
        <App />
      </Suspense>
    </HashRouter>
  </React.StrictMode>,
);
