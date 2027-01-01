// Native /statusline execution: a bounded shell command feeds a separate,
// non-account VS Code status-bar item through the existing StatusBar refresh.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const rootDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const outDir = mkdtempSync(path.join(os.tmpdir(), "r4-statusline-command-test-"));
const workspaceDir = path.join(outDir, "workspace");
mkdirSync(workspaceDir);
process.on("exit", () => rmSync(outDir, { recursive: true, force: true }));

const require = createRequire(import.meta.url);
const repoRequire = createRequire(path.join(rootDir, "..", "packages/r4-app/package.json"));
let esbuild;
try {
  esbuild = require("esbuild");
} catch {
  esbuild = repoRequire("esbuild");
}
const Module = require("node:module");
const stubPath = path.join(rootDir, "test", "vscode-stub.cjs");
const originalResolve = Module._resolveFilename;
Module._resolveFilename = function (request, parent, isMain, options) {
  if (request === "vscode") return stubPath;
  return originalResolve.call(this, request, parent, isMain, options);
};
const stub = require(stubPath);

function bundleHost(entry) {
  const outfile = path.join(outDir, `${entry.replace(/[^\w]+/g, "-")}.cjs`);
  esbuild.buildSync({
    entryPoints: [path.join(rootDir, entry)],
    bundle: true,
    platform: "node",
    format: "cjs",
    outfile,
    external: ["vscode"],
    logLevel: "warning",
  });
  return require(outfile);
}

const configuration = { command: "" };
stub.StatusBarAlignment = { Left: 1, Right: 2 };
stub.ThemeColor = class { constructor(id) { this.id = id; } };
stub.workspace.workspaceFolders = [{ uri: { fsPath: workspaceDir } }];
stub.workspace.getConfiguration = () => ({
  get: (key, fallback) => key === "statusline.command" ? configuration.command : fallback,
});

const { runStatuslineCommand, StatuslineCommand } = bundleHost("src/statusline-command.ts");
const { StatusBar } = bundleHost("src/status-bar.ts");

function shellQuote(value) {
  return `'${value.replaceAll("'", `'\\''`)}'`;
}

function nodeCommand(source, ...args) {
  return [process.execPath, "-e", source, ...args].map(shellQuote).join(" ");
}

function fakeItem(id, alignment, priority) {
  return {
    id,
    alignment,
    priority,
    text: "",
    visible: false,
    disposed: false,
    show() { this.visible = true; },
    hide() { this.visible = false; },
    dispose() { this.disposed = true; },
  };
}

function makeStatusBar() {
  const items = [];
  stub.window.createStatusBarItem = (...args) => {
    const item = fakeItem(...args);
    items.push(item);
    return item;
  };
  const auth = {
    isConfigured: async () => true,
    listCliSources: () => [{ name: "fixture", url: "http://127.0.0.1:64992/" }],
    getActiveCliSource: async () => undefined,
    getAccountName: async () => "alice",
    getGatewayUrl: async () => "http://127.0.0.1:64992",
  };
  const client = { probeHealth: async () => "ok" };
  const bar = new StatusBar(auth, () => client);
  return { bar, account: items[0], custom: items[1] };
}

test("statusline command renders its first stdout line", async (t) => {
  await t.test("real child processes succeed, fail and time out without exposing stderr", async () => {
    const longLine = "x".repeat(80);
    const success = nodeCommand(`process.stdout.write(${JSON.stringify(`${longLine}\nignored\n`)})`);
    assert.equal(await runStatuslineCommand(success, workspaceDir), `${"x".repeat(59)}…`);

    const cwdCheck = nodeCommand("process.stdout.write(process.cwd() === process.argv[1] ? 'correct-cwd' : 'wrong-cwd')");
    assert.equal(await runStatuslineCommand(`${cwdCheck} ${JSON.stringify(workspaceDir)}`, workspaceDir), "correct-cwd");

    const failure = nodeCommand("process.stdout.write('must not stay\\n'); process.stderr.write('secret stderr\\n'); process.exit(7)");
    assert.equal(await runStatuslineCommand(failure, workspaceDir), "");
    assert.equal(await runStatuslineCommand("r4-command-that-does-not-exist-5614", workspaceDir), "");
    assert.equal(await runStatuslineCommand(nodeCommand("setTimeout(() => {}, 10000)"), workspaceDir, 50), "");
    assert.equal(await runStatuslineCommand("   ", workspaceDir), "");

    stub.workspace.workspaceFolders = undefined;
    assert.equal(await runStatuslineCommand(`${cwdCheck} ${JSON.stringify(process.cwd())}`), "correct-cwd");
    stub.workspace.workspaceFolders = [{ uri: { fsPath: workspaceDir } }];
  });

  await t.test("a fake item shows clipped stdout and clears on empty output or failure", async () => {
    const item = fakeItem("r4.statusline", 1, 49);
    const statusline = new StatuslineCommand(item);
    configuration.command = nodeCommand("process.stdout.write('first line\\nsecond line\\n')");
    await statusline.refresh();
    assert.equal(item.text, "first line");
    assert.equal(item.visible, true);

    configuration.command = nodeCommand("process.stdout.write('\\nignored')");
    await statusline.refresh();
    assert.equal(item.text, "");
    assert.equal(item.visible, false);

    configuration.command = nodeCommand("process.stdout.write('temporary')");
    await statusline.refresh();
    configuration.command = nodeCommand("process.stdout.write('stale'); process.exit(2)");
    await statusline.refresh();
    assert.equal(item.text, "");
    assert.equal(item.visible, false);
    statusline.dispose();
    assert.equal(item.disposed, true);
  });

  await t.test("StatusBar constructs, single-flights, refreshes and disposes only the custom item", async () => {
    const countPath = path.join(outDir, "process-count");
    configuration.command = nodeCommand(
      "require('node:fs').appendFileSync(process.argv[1], 'x'); process.stdout.write('from status bar\\nignored')",
      countPath,
    );
    const { bar, account, custom } = makeStatusBar();
    assert.notEqual(account, custom);
    assert.equal(custom.id, "r4.statusline");

    await Promise.all([bar.refresh(), bar.refresh(), bar.refresh()]);
    assert.equal(readFileSync(countPath, "utf8"), "x", "concurrent refreshes share one process");
    assert.equal(custom.text, "from status bar");
    assert.equal(custom.visible, true);
    assert.equal(account.text, "$(cloud) R4: fixture · alice");
    const accountView = {
      text: account.text,
      tooltip: account.tooltip,
      command: account.command,
      backgroundColor: account.backgroundColor,
    };

    configuration.command = nodeCommand("process.stdout.write('stale'); process.exit(9)");
    await bar.refresh();
    assert.equal(custom.text, "");
    assert.equal(custom.visible, false);
    assert.deepEqual({
      text: account.text,
      tooltip: account.tooltip,
      command: account.command,
      backgroundColor: account.backgroundColor,
    }, accountView);

    bar.dispose();
    assert.equal(custom.disposed, true);
    assert.equal(account.disposed, true);
  });
});
