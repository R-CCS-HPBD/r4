// F-16: `/work manifest` inspects native workflow result manifests read-only.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { EventEmitter } from "node:events";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const rootDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const outDir = mkdtempSync(path.join(os.tmpdir(), "r4-work-manifest-"));
const bundle = path.join(outDir, "host.cjs");
const localEsbuild = path.join(rootDir, "node_modules", "esbuild", "bin", "esbuild");
const buildArgs = ["src/bridge/bridge-agent-host.ts", "--bundle", "--platform=node", "--format=cjs", `--outfile=${bundle}`];
if (existsSync(localEsbuild)) {
  execFileSync(localEsbuild, buildArgs, { cwd: rootDir, stdio: "pipe" });
} else {
  execFileSync("bun", ["build", ...buildArgs], { cwd: rootDir, stdio: "pipe" });
}
const { BridgeAgentHost } = createRequire(import.meta.url)(bundle);
process.on("exit", () => rmSync(outDir, { recursive: true, force: true }));

const SESSION = { id: "s-1", name: "Session", interaction_mode: "chat", venue: "local", web_access: { mode: "none", domains: [], source: "prompt" } };
const NO_MANIFEST = "No native result manifest is available for this execution.";

class FakeBridge extends EventEmitter {
  constructor(handlers) {
    super();
    this.initResult = { session: SESSION, bridge_protocol: 1 };
    this.calls = [];
    this.handlers = { list_sessions: () => ({ sessions: [] }), ...handlers };
  }
  get turnInFlight() { return false; }
  async ensureStarted() {}
  async reconnect() {}
  async request(method, params = {}, timeoutMs) {
    this.calls.push([method, params, timeoutMs]);
    const handler = this.handlers[method];
    if (handler instanceof Error) throw handler;
    return typeof handler === "function" ? await handler(params, this) : (handler ?? {});
  }
  respondApproval() {}
  respondAskUser() {}
  cancelTurn() {}
}

async function run(command, handlers = {}) {
  const posts = [];
  const bridge = new FakeBridge(handlers);
  const host = new BridgeAgentHost(bridge, (message) => posts.push(message), {});
  await host.initialize();
  await host.send(command);
  const card = posts.filter((post) => post.type === "slashOutput").at(-1);
  const calls = bridge.calls.filter(([method]) => method === "workflow.results");
  return { calls, lines: card?.lines ?? [], posts };
}

test("/work manifest renders the returned native manifest and output metadata", async () => {
  const result = await run("/work manifest exec-native", {
    "workflow.results": {
      schema_version: 1,
      execution_id: "exec-native",
      outputs: [
        {
          bucket: "returned-bucket-must-not-be-reconstructed",
          key: "runs/exec-native/report.json",
          role: "report",
          media_type: "application/json",
          size_bytes: 128,
          checksum: { algorithm: "sha256", value: "a".repeat(64), state: "verified" },
        },
        {
          uri: "s3://native-results/runs/exec-native/empty.txt",
          role: "log",
          media_type: "text/plain",
          size: 0,
          checksum: "b".repeat(64),
        },
      ],
    },
  });

  assert.deepEqual(result.calls, [["workflow.results", { execution_id: "exec-native", native: true }, 30_000]]);
  assert.equal(result.lines.length, 1);
  assert.equal(result.lines[0].kind, "info");
  const text = result.lines[0].text;
  assert.match(text, /schema_version: 1/);
  assert.match(text, /execution_id: exec-native/);
  assert.match(text, /output 1:\n  native URI\/key: runs\/exec-native\/report\.json/);
  assert.match(text, /role: report/);
  assert.match(text, /media type: application\/json/);
  assert.match(text, /size: 128 bytes/);
  assert.match(text, /sha256: a{64}/);
  assert.match(text, /checksum state: verified/);
  assert.match(text, /output 2:\n  native URI\/key: s3:\/\/native-results\/runs\/exec-native\/empty\.txt/);
  assert.match(text, /size: 0 bytes/);
  assert.match(text, /checksum: b{64}/);
  assert.doesNotMatch(text, /returned-bucket-must-not-be-reconstructed/);
});

test("/work manifest reports absent and legacy results without fabricating fields", async () => {
  for (const response of [
    null,
    {},
    { execution_id: "exec-legacy", status: "succeeded", artifacts: ["result.json"], outputs: ["stdout.log"] },
    { schema_version: 1, execution_id: "exec-legacy", outputs: "not-a-list" },
  ]) {
    const result = await run("/work manifest exec-legacy", { "workflow.results": response });
    assert.deepEqual(result.calls, [["workflow.results", { execution_id: "exec-legacy", native: true }, 30_000]]);
    assert.deepEqual(result.lines, [{ kind: "info", text: NO_MANIFEST }]);
    assert.equal(result.lines[0].text.includes("schema_version:"), false);
    assert.equal(result.lines[0].text.includes("result.json"), false);
  }
});

test("/work manifest rejects missing and extra arguments before any bridge call", async () => {
  for (const command of ["/work manifest", "/work manifest exec-1 extra", "/work manifest exec-1 --download"]) {
    const result = await run(command);
    assert.deepEqual(result.calls, [], command);
    assert.deepEqual(result.lines, [{ kind: "error", text: "usage: /work manifest <execution>" }], command);
  }
});
