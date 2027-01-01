// Bundle one webview module for a node:test file (the bundle-then-test
// pattern of the store tests), in a scratch directory that is removed.
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const rootDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

export function bundleWebviewModule(entry) {
  const outDir = mkdtempSync(path.join(os.tmpdir(), "r4-webview-lib-"));
  const outfile = path.join(outDir, "module.cjs");
  try {
    execFileSync(
      path.join(rootDir, "node_modules", "esbuild", "bin", "esbuild"),
      [entry, "--bundle", "--platform=node", "--format=cjs", "--loader:.tsx=tsx", "--alias:@=./webview-ui/src", `--outfile=${outfile}`],
      { stdio: "inherit", cwd: rootDir },
    );
    return createRequire(import.meta.url)(outfile);
  } finally {
    rmSync(outDir, { recursive: true, force: true });
  }
}
