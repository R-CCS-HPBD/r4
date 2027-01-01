// Bundles a host module (src/…) for a node:test file, with `vscode`
// resolved to test/vscode-stub.cjs. `stub` is that module: a test sets on it
// the few `vscode` members its subject calls.
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const rootDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const stubPath = path.join(rootDir, "test", "vscode-stub.cjs");
const outDir = mkdtempSync(path.join(os.tmpdir(), "r4-host-bundle-"));
process.on("exit", () => rmSync(outDir, { recursive: true, force: true }));

const require = createRequire(import.meta.url);
const Module = require("node:module");
const originalResolve = Module._resolveFilename;
Module._resolveFilename = function (request, parent, isMain, options) {
  if (request === "vscode") return stubPath;
  return originalResolve.call(this, request, parent, isMain, options);
};

export const stub = require(stubPath);

export function bundleHost(entry) {
  const out = path.join(outDir, `${entry.replace(/[^\w]+/g, "-")}.cjs`);
  execFileSync(
    path.join(rootDir, "node_modules", "esbuild", "bin", "esbuild"),
    [entry, "--bundle", "--platform=node", "--format=cjs", `--outfile=${out}`, "--external:vscode", "--log-level=warning"],
    { stdio: "inherit", cwd: rootDir },
  );
  return require(out);
}

/** An error like `GatewayError`: the server's status and its raw text. */
export function serverError(status, text) {
  return Object.assign(new Error(text), { status });
}
