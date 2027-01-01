// F-16: read-only workflow version history through the real bridge chat host.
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
const outDir = mkdtempSync(path.join(os.tmpdir(), "r4-workflow-versions-chat-"));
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

const SESSION = { id: "s-1", name: "Session", model: "m", created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z" };
const DEFAULT_DIGEST = "a".repeat(64);
const OLD_DIGEST = "b".repeat(64);
const CATALOG = {
  workflows: [
    {
      workflow_name: "demo",
      name: "demo",
      version: "2.0.0",
      versions: [
        {
          version: "2.0.0",
          source_sha256: DEFAULT_DIGEST,
          created_at: "2026-02-03T04:05:06Z",
          run_count: 4,
          last_run_at: "2026-02-04T05:06:07Z",
        },
        {
          version: "1.0.0",
          source_sha256: OLD_DIGEST,
          created_at: "2026-01-02T03:04:05Z",
          run_count: 1,
          last_run_at: "2026-01-03T04:05:06Z",
        },
      ],
    },
    { workflow_name: "other", name: "other", version: "9.0.0", versions: ["9.0.0"] },
  ],
};

async function run(command, replies = {}) {
  const bridge = new EventEmitter();
  bridge.initResult = {};
  bridge.turnInFlight = false;
  bridge.ensureStarted = async () => undefined;
  bridge.reconnect = async () => undefined;
  bridge.respondApproval = () => undefined;
  bridge.respondQuestion = () => undefined;
  const calls = [];
  bridge.request = async (method, params) => {
    calls.push([method, params]);
    const reply = replies[method];
    if (reply instanceof Error) throw reply;
    if (typeof reply === "function") return reply(params);
    if (reply !== undefined) return reply;
    if (method === "get_session") return { session: SESSION, messages: [] };
    if (method === "list_sessions") return { sessions: [SESSION] };
    if (method === "workflow.list") return CATALOG;
    if (method === "dispatch_slash_command") return { handled: true, output: [], state: { session: SESSION } };
    return {};
  };
  const posts = [];
  const host = new BridgeAgentHost(bridge, (message) => posts.push(message), {});
  await host.initialize();
  calls.length = 0;
  posts.length = 0;
  await host.send(command);
  return {
    calls,
    posts,
    lines: posts.filter((post) => post.type === "slashOutput").flatMap((post) => post.lines),
  };
}

test("/workflow versions NAME reads one catalog and renders default-first metadata without running", async () => {
  const result = await run("/workflow versions demo");

  assert.deepEqual(result.calls, [["workflow.list", {}]]);
  assert.equal(result.calls.some(([method]) => method === "workflow.run"), false);
  assert.deepEqual(result.lines, [
    { kind: "info", text: "demo versions: 2.0.0 (default) · 1.0.0" },
    {
      kind: "info",
      text: "demo@2.0.0 · digest aaaaaaaaaaaa · created 2026-02-03T04:05:06Z · runs 4 · last run 2026-02-04T05:06:07Z",
    },
    {
      kind: "info",
      text: "demo@1.0.0 · digest bbbbbbbbbbbb · created 2026-01-02T03:04:05Z · runs 1 · last run 2026-01-03T04:05:06Z",
    },
  ]);
});

test("string version rows keep the catalog default and omit absent per-version metadata", async () => {
  const result = await run("/workflow versions demo", {
    "workflow.list": {
      workflows: [{
        workflow_name: "demo",
        version: "2.0.0",
        versions: ["2.0.0", "1.0.0"],
        source_sha256: DEFAULT_DIGEST,
        created_at: "2026-02-03T04:05:06Z",
        run_count: 4,
        last_run_at: "2026-02-04T05:06:07Z",
      }],
    },
  });

  assert.deepEqual(result.calls, [["workflow.list", {}]]);
  assert.deepEqual(result.lines, [
    { kind: "info", text: "demo versions: 2.0.0 (default) · 1.0.0" },
    { kind: "info", text: "demo@2.0.0 · digest aaaaaaaaaaaa · created 2026-02-03T04:05:06Z · runs 4 · last run 2026-02-04T05:06:07Z" },
    { kind: "info", text: "demo@1.0.0" },
  ]);
});

test("/work versions NAME is the same read-only view", async () => {
  const result = await run("/work versions demo");

  assert.deepEqual(result.calls, [["workflow.list", {}]]);
  assert.equal(result.calls.some(([method]) => method === "workflow.run"), false);
  assert.deepEqual(result.lines, [
    { kind: "info", text: "demo versions: 2.0.0 (default) · 1.0.0" },
    {
      kind: "info",
      text: "demo@2.0.0 · digest aaaaaaaaaaaa · created 2026-02-03T04:05:06Z · runs 4 · last run 2026-02-04T05:06:07Z",
    },
    {
      kind: "info",
      text: "demo@1.0.0 · digest bbbbbbbbbbbb · created 2026-01-02T03:04:05Z · runs 1 · last run 2026-01-03T04:05:06Z",
    },
  ]);
});

test("an absent workflow has an honest empty state", async () => {
  const result = await run("/workflow versions missing", { "workflow.list": { workflows: [] } });

  assert.deepEqual(result.calls, [["workflow.list", {}]]);
  assert.deepEqual(result.lines, [{ kind: "info", text: "No workflow named 'missing' is registered." }]);
});

test("an older single-version row keeps its version and omits absent metadata", async () => {
  const result = await run("/work versions legacy", {
    "workflow.list": { workflows: [{ workflow_name: "legacy", version: "1.0.0", source_sha256: OLD_DIGEST }] },
  });

  assert.deepEqual(result.lines, [
    { kind: "info", text: "legacy versions: 1.0.0 (default)" },
    { kind: "info", text: "legacy@1.0.0 · digest bbbbbbbbbbbb" },
  ]);
});

test("missing names and extra arguments are bounded usage errors without an RPC", async () => {
  for (const command of ["/workflow versions", "/workflow versions demo extra", "/work versions", "/work versions demo extra"]) {
    const result = await run(command);
    assert.deepEqual(result.calls, [], command);
    assert.deepEqual(result.lines, [{ kind: "error", text: `usage: ${command.split(" ").slice(0, 2).join(" ")} <name>` }], command);
  }
});

test("other /workflow forms retain backend dispatch", async () => {
  for (const command of ["/workflow list", "/workflow trigger demo"]) {
    const result = await run(command, {
      dispatch_slash_command: { handled: true, output: [{ kind: "info", text: "backend response" }], state: { session: SESSION } },
    });
    assert.equal(result.calls.some(([method]) => method === "dispatch_slash_command"), true, command);
    assert.equal(result.calls.some(([method]) => method === "workflow.list"), false, command);
    assert.equal(result.calls.some(([method]) => method === "workflow.run"), false, command);
    assert.deepEqual(result.lines, [{ kind: "info", text: "backend response" }], command);
  }
});
