/** Entry of the built app: mount App on #root with the real browser. */

import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import "../../r4-design/tokens.css";
import "../../r4-console-ui/src/styles/console.css";
import "./app.css";

import { App } from "./App";
import { browserEnv } from "./env";
import { appBase } from "./lib/route";

const root = document.getElementById("root");
if (root !== null) {
  createRoot(root).render(
    <StrictMode>
      <App env={browserEnv(appBase(import.meta.env.BASE_URL))} />
    </StrictMode>,
  );
}
