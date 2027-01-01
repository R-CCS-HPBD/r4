/** Entry of the built app: mount App on #root with the real browser. */

import React, { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import "../../r4-design/tokens.css";
import "./theme-light.css";
import "../../r4-console-ui/src/styles/console.css";
import "./app.css";

import { App } from "./App";
import { R4WorkspaceProof } from "./chat/R4WorkspaceProof";
import { browserEnv } from "./env";
import { appBase } from "./lib/route";

const root = document.getElementById("root");
if (root !== null) {
  const designProof = import.meta.env.DEV && window.location.pathname.endsWith("/rw1");
  createRoot(root).render(
    <StrictMode>
      {designProof ? <R4WorkspaceProof /> : <App env={browserEnv(appBase(import.meta.env.BASE_URL))} />}
    </StrictMode>,
  );
}
