// F-16: read-only workflow execution operations through the /workflow chat alias.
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
const outDir = mkdtempSync(path.join(os.tmpdir(), "r4-workflow-alias-execution-"));
const bundle = path.join(outDir, "host.cjs");
const localEsbuild = path.join(rootDir, "node_modules", "esbuild", "bin", "esbuild");
const buildArgs = ["src/bridge/bridge-agent-host.ts", "--bundle", "--platform=node", "--format=cjs", `--outfile=${bundle}`];
if (existsSync(localEsbuild)) {
  execFileSync(localEsbuild, buildArgs, { cwd: rootDir, stdio: "pipe" });
} else {
  execFileSync("bun", ["build", ...buildArgs], { cwd: rootDir, stdio: "pipe" });
}
const require = createRequire(import.meta.url);
const { BridgeAgentHost } = require(bundle);
const SESSION = { session_id: "session-1", title: "Workflow alias execution test" };

test.after(() => rmSync(outDir, { recursive: true, force: true }));

class FakeBridge extends EventEmitter {
  initResult = { session: SESSION };
  turnInFlight = false;
  calls = [];
  handlers;

  constructor(handlers) {
    super();
    this.handlers = handlers;
  }

  async ensureStarted() {}
  async reconnect() {}
  async request(method, params = {}) {
    this.calls.push([method, params]);
    const handler = this.handlers[method];
    if (handler instanceof Error) throw handler;
    return handler ?? {};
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
  bridge.calls.length = 0;
  await host.send(command);
  const card = posts.filter((post) => post.type === "slashOutput").at(-1);
  return { calls: bridge.calls, lines: card?.lines ?? [] };
}

const READS = [
  {
    command: "/workflow status exec-42",
    method: "workflow.status",
    params: { execution_id: "exec-42" },
    reply: { execution_id: "exec-42", status: "running" },
    lines: [{ kind: "info", text: "exec-42 · running" }],
  },
  {
    command: "/workflow results exec-results",
    method: "workflow.results",
    params: { execution_id: "exec-results", native: true },
    reply: {
      execution_id: "exec-results",
      status: "succeeded",
      artifacts: [{ key: "artifact.json" }],
      outputs: { steps: { prepare: { output_keys: ["prepare.json"] } }, final: { answer: 42 } },
    },
    lines: [{
      kind: "info",
      text: [
        "workflow results",
        "execution: exec-results",
        "status: succeeded",
        "artifacts: 1 item(s)",
        "steps: 1 step result(s)",
        'final: {"answer":42}',
      ].join("\n"),
    }],
  },
  {
    command: "/workflow executions",
    method: "workflow.executions.list",
    params: { limit: 50 },
    reply: { executions: [{ execution_id: "exec-42", workflow_name: "demo", status: "running" }] },
    lines: [{
      kind: "info",
      text: "workflow executions (1)\nexec-42 · demo · running\n  submitted_at: - · started_at: - · finished_at: -",
    }],
  },
  {
    command: "/workflow logs exec-42",
    method: "workflow.logs",
    params: { execution_id: "exec-42" },
    reply: { lines: [{ kind: "info", text: "fit failed" }], notice: "note: logs are best-effort" },
    lines: [{ kind: "info", text: "fit failed" }, { kind: "info", text: "note: logs are best-effort" }],
  },
];

test("/workflow execution reads use the WorkVerbs bridge requests and output", async () => {
  for (const { command, method, params, reply, lines } of READS) {
    const result = await run(command, { [method]: reply });
    assert.deepEqual(result.calls, [[method, params]], command);
    assert.deepEqual(result.lines, lines, command);
  }
});

test("unrelated and write /workflow forms retain backend dispatch", async () => {
  for (const command of [
    "/workflow list",
    "/workflow run demo",
    "/workflow trigger demo",
    "/workflow cancel exec-42",
    "/workflow delete demo",
    "/workflow export demo",
  ]) {
    const result = await run(command, {
      dispatch_slash_command: {
        handled: true,
        output: [{ kind: "info", text: "backend response" }],
        state: { session: SESSION },
      },
    });
    assert.deepEqual(result.calls.filter(([method]) => method === "dispatch_slash_command"), [["dispatch_slash_command", { command }]], command);
    assert.equal(result.calls.some(([method]) => method.startsWith("workflow.")), false, command);
    assert.deepEqual(result.lines, [{ kind: "info", text: "backend response" }], command);
  }
});
