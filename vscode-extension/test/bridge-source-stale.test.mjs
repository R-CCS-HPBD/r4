// The default bridge backend forwards the console's stale-source warning to
// the existing webview event. No ACP process or webview reducer is involved.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { EventEmitter } from "node:events";
import { chmodSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import Module from "node:module";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import { setImmediate as tick } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const rootDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const outDir = mkdtempSync(path.join(os.tmpdir(), "r4-bridge-source-stale-"));
const vscodeStubPath = path.join(rootDir, "test", "vscode-stub.cjs");
const require = createRequire(import.meta.url);
const repoRequire = createRequire(path.join(rootDir, "..", "packages/r4-app/package.json"));
// Source-only checkouts keep esbuild in the sibling app, as the other
// dependency-light webview tests already allow.
let esbuild;
try {
  esbuild = require.resolve("esbuild/bin/esbuild");
} catch {
  esbuild = repoRequire.resolve("esbuild/bin/esbuild");
}
process.on("exit", () => rmSync(outDir, { recursive: true, force: true }));

execFileSync(
  esbuild,
  [
    "src/bridge/companion-bridge.ts",
    "src/agent-view.ts",
    "--bundle",
    "--platform=node",
    "--format=cjs",
    "--external:vscode",
    "--out-extension:.js=.cjs",
    `--outdir=${outDir}`,
  ],
  { cwd: rootDir, stdio: "pipe" },
);
execFileSync(
  esbuild,
  [
    path.join(rootDir, "src/source-identity.ts"),
    "--bundle",
    "--platform=node",
    "--format=cjs",
    `--outfile=${path.join(outDir, "source-identity.cjs")}`,
  ],
  { cwd: rootDir, stdio: "pipe" },
);

const originalResolveFilename = Module._resolveFilename;
Module._resolveFilename = function resolveFilename(request, parent, isMain, options) {
  if (request === "vscode") return vscodeStubPath;
  return originalResolveFilename.call(this, request, parent, isMain, options);
};
const { CompanionBridge } = require(path.join(outDir, "bridge", "companion-bridge.cjs"));
const { R4AgentViewProvider } = require(path.join(outDir, "agent-view.cjs"));
const { computeSourceDigest } = require(path.join(outDir, "source-identity.cjs"));
Module._resolveFilename = originalResolveFilename;

const WARNING = "r4 source changed since this bridge started — restart `r4 console` for fresh code";
const SESSION = { id: "session-1", name: "Source stale test" };

class FakeProcess extends EventEmitter {
  constructor(source) {
    super();
    this.stdin = new PassThrough();
    this.stdout = new PassThrough();
    this.stderr = new PassThrough();
    let buffer = "";
    this.stdin.setEncoding("utf8");
    this.stdin.on("data", (chunk) => {
      buffer += chunk;
      let newline;
      while ((newline = buffer.indexOf("\n")) !== -1) {
        const line = JSON.parse(buffer.slice(0, newline));
        buffer = buffer.slice(newline + 1);
        this.reply(line, source);
      }
    });
  }

  reply(line, source) {
    if (!line.method) return;
    let result = {};
    if (line.method === "initialize") {
      result = { session: SESSION, bridge_protocol: 1, ...(source ? { source } : {}) };
    } else if (line.method === "list_sessions") {
      result = { sessions: [SESSION] };
    }
    this.stdout.write(`${JSON.stringify({ id: line.id, ok: true, result })}\n`);
  }

  kill(signal) {
    this.emit("exit", 0, signal);
  }
}

async function waitFor(predicate, label) {
  const deadline = Date.now() + 5_000;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${label}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

function createHarness(t, mode) {
  const sourceDir = mkdtempSync(path.join(os.tmpdir(), "r4-source-stale-tree-"));
  writeFileSync(path.join(sourceDir, "bridge.py"), "VALUE = 1\n");
  let source;
  if (mode === "stale") source = { digest: "0".repeat(16), source_dir: sourceDir };
  if (mode === "fresh") source = { digest: computeSourceDigest(sourceDir), source_dir: sourceDir };
  if (mode === "missing-dir") source = { digest: "0".repeat(16), source_dir: path.join(sourceDir, "absent") };
  if (mode === "unreadable") {
    source = { digest: "0".repeat(16), source_dir: sourceDir };
    chmodSync(sourceDir, 0);
  }

  const bridge = new CompanionBridge({
    python: "python",
    workspace: sourceDir,
    env: {},
    killGraceMs: 10,
    spawner: () => new FakeProcess(source),
  });
  const posted = [];
  const provider = new R4AgentViewProvider(
    () => { throw new Error("the bridge test must not start ACP"); },
    () => undefined,
    async () => undefined,
  );
  provider.setBridgeFactory(() => bridge);
  let receiveMessage;
  const view = {
    webview: {
      cspSource: "test-csp",
      html: "",
      options: {},
      postMessage(message) {
        posted.push(message);
        return Promise.resolve(true);
      },
      onDidReceiveMessage(listener) {
        receiveMessage = listener;
        return { dispose() {} };
      },
    },
    onDidDispose() {
      return { dispose() {} };
    },
  };
  provider.resolveWebviewView(view);
  const messageToken = view.webview.html.match(/const messageToken = "([^"]+)";/)?.[1];
  assert.ok(messageToken, "Webview must contain a message token");
  t.after(async () => {
    await bridge.shutdown();
    chmodSync(sourceDir, 0o700);
    rmSync(sourceDir, { recursive: true, force: true });
  });
  return {
    bridge,
    posted,
    async start() {
      receiveMessage({ type: "ready", messageToken });
      await waitFor(
        () => posted.some((message) => message.type === "status" && message.status === "ready"),
        "bridge initialization",
      );
      await tick();
    },
  };
}

function staleMessages(posted) {
  return posted.filter((message) => message.type === "sourceStale");
}

test("test_bridge_source_stale_event_reaches_webview", async (t) => {
  const harness = createHarness(t, "stale");
  const emitted = [];
  harness.bridge.on("source_stale", (text) => emitted.push(text));
  await harness.start();

  assert.ok(harness.posted.some((message) => message.type === "backendInfo" && message.backend === "bridge"));
  assert.deepEqual(emitted, [WARNING]);
  assert.deepEqual(staleMessages(harness.posted), [{ type: "sourceStale", text: WARNING }]);
});

test("a fresh source identity produces no sourceStale message", async (t) => {
  const harness = createHarness(t, "fresh");
  const emitted = [];
  harness.bridge.on("source_stale", (text) => emitted.push(text));
  await harness.start();

  assert.deepEqual(emitted, []);
  assert.deepEqual(staleMessages(harness.posted), []);
});

test("an initialize result without source produces no sourceStale message", async (t) => {
  const harness = createHarness(t, "absent");
  await harness.start();

  assert.deepEqual(staleMessages(harness.posted), []);
});

test("a missing source directory preserves the degraded no-warning behavior", async (t) => {
  const harness = createHarness(t, "missing-dir");
  await harness.start();

  assert.deepEqual(staleMessages(harness.posted), []);
});

test("an unreadable source directory preserves the degraded no-warning behavior", async (t) => {
  if (process.platform === "win32" || process.getuid?.() === 0) {
    t.skip("directory permissions cannot make this tree unreadable for the current user");
    return;
  }
  const harness = createHarness(t, "unreadable");
  try {
    readdirSync(harness.sourceDir);
    t.skip("the current user can still read a mode-000 directory");
    return;
  } catch {
    // The bridge must take the same degraded path as the identity helper.
  }
  await harness.start();

  assert.deepEqual(staleMessages(harness.posted), []);
});
