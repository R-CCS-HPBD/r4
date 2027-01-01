// Render webview components to static markup in node:test: what a component
// shows for a given state and view size is asserted on its real output, not
// on its source text. React comes from webview-ui/node_modules; no effect
// runs (server rendering), so nothing touches a bridge or a DOM.
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const rootDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

export function bundleWebviewRenderer() {
  const outDir = mkdtempSync(path.join(os.tmpdir(), "r4-webview-render-"));
  const outfile = path.join(outDir, "render.cjs");
  try {
    execFileSync(
      path.join(rootDir, "node_modules", "esbuild", "bin", "esbuild"),
      [
        "test/webview-render-entry.tsx",
        "--bundle",
        "--platform=node",
        "--format=cjs",
        "--jsx=automatic",
        "--loader:.tsx=tsx",
        "--loader:.css=empty",
        "--log-level=error",
        "--define:process.env.NODE_ENV=\"production\"",
        "--alias:@=./webview-ui/src",
        "--alias:react=./webview-ui/node_modules/react",
        "--alias:react-dom=./webview-ui/node_modules/react-dom",
        `--outfile=${outfile}`,
      ],
      { stdio: "inherit", cwd: rootDir },
    );
    return createRequire(import.meta.url)(outfile);
  } finally {
    rmSync(outDir, { recursive: true, force: true });
  }
}

/** Run `render` with the webview's viewport set to `width` x `height`. */
export function atViewSize(width, height, render) {
  const had = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", { value: { innerWidth: width, innerHeight: height }, configurable: true, writable: true });
  try {
    return render();
  } finally {
    if (had) Object.defineProperty(globalThis, "window", had);
    else delete globalThis.window;
  }
}
