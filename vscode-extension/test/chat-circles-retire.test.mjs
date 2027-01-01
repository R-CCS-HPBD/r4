// Native /circles retire uses the companion's server-authorized RPC.
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { registerHooks, stripTypeScriptTypes } from "node:module";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const rootDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith(".") && (!path.extname(specifier) || specifier.endsWith(".gen"))) {
      try {
        return nextResolve(`${specifier}.ts`, context);
      } catch {
        // The package's own resolver handles the other extensionless imports.
      }
    }
    return nextResolve(specifier, context);
  },
  load(specifier, context, nextLoad) {
    if (specifier.endsWith(".ts")) {
      return {
        format: "module",
        shortCircuit: true,
        source: stripTypeScriptTypes(readFileSync(fileURLToPath(specifier), "utf8"), { mode: "transform" }),
      };
    }
    return nextLoad(specifier, context);
  },
});

const { BridgeAgentHost } = await import(pathToFileURL(path.join(rootDir, "src/bridge/bridge-agent-host.ts")).href);
const { BridgeRequestError } = await import(pathToFileURL(path.join(rootDir, "../packages/r4-tui-v3/src/bridge/wire.ts")).href);

const CIRCLE_WRITE_METHODS = [
  "circles.create",
  "circles.member_add",
  "circles.member_remove",
  "circles.retire",
];

async function run(command, replies = {}) {
  const calls = [];
  const agentCalls = [];
  const posts = [];
  const bridge = new EventEmitter();
  bridge.initResult = { config: { username: "account-a" } };
  bridge.ensureStarted = async () => {};
  bridge.reconnect = async () => {};
  bridge.request = async (method, params) => {
    calls.push({ method, params });
    if (method === "dispatch_slash_command" || method === "send_message") agentCalls.push({ method, params });
    const reply = Object.hasOwn(replies, method)
      ? replies[method]
      : {
          status: "ok",
          circle: {
            project_id: params.project_id,
            circle_id: params.circle_id,
            name: "Research Circle",
            owner_id: "account-a",
            status: "retired",
            retired_at: "2026-10-20T00:00:00Z",
          },
        };
    if (reply instanceof Error) throw reply;
    return typeof reply === "function" ? reply(params) : reply;
  };
  const host = new BridgeAgentHost(bridge, (message) => posts.push(message), {});
  await host.send(command);
  const card = posts.find((message) => message.type === "slashOutput");
  return {
    calls,
    card,
    assertNoAgentTurn() {
      assert.deepEqual(agentCalls, []);
    },
    assertNoOtherCircleWrites() {
      assert.deepEqual(calls.filter(({ method }) => CIRCLE_WRITE_METHODS.includes(method) && method !== "circles.retire"), []);
    },
  };
}

test("/circles retire sends only circles.retire and renders the returned retired circle", async () => {
  const ctx = await run("/circles retire proj-a circle-7");
  assert.deepEqual(ctx.calls, [
    { method: "circles.retire", params: { project_id: "proj-a", circle_id: "circle-7" } },
  ]);
  assert.deepEqual(ctx.card?.lines, [
    { kind: "info", text: "Circle proj-a/circle-7 retired." },
  ]);
  ctx.assertNoAgentTurn();
  ctx.assertNoOtherCircleWrites();
});

for (const command of [
  "/circles retire",
  "/circles retire proj-a",
  "/circles retire proj-a circle-7 extra",
]) {
  test(`${command} reports retire usage without a bridge request or agent turn`, async () => {
    const ctx = await run(command);
    assert.deepEqual(ctx.card?.lines, [
      { kind: "error", text: "circles: usage: /circles retire PROJECT CIRCLE" },
    ]);
    assert.deepEqual(ctx.calls, []);
    ctx.assertNoAgentTurn();
    ctx.assertNoOtherCircleWrites();
  });
}

for (const [label, reply] of [
  ["empty", {}],
  ["null", null],
  ["missing circle id", { status: "ok", circle: { project_id: "proj-a", status: "retired" } }],
  ["active circle", { status: "ok", circle: { project_id: "proj-a", circle_id: "circle-7", status: "active" } }],
]) {
  test(`a ${label} retire success reply is invalid without an agent turn`, async () => {
    const ctx = await run("/circles retire proj-a circle-7", { "circles.retire": reply });
    assert.deepEqual(ctx.card?.lines, [
      { kind: "error", text: "circles: the bridge sent no valid circle" },
    ]);
    assert.deepEqual(ctx.calls, [
      { method: "circles.retire", params: { project_id: "proj-a", circle_id: "circle-7" } },
    ]);
    ctx.assertNoAgentTurn();
    ctx.assertNoOtherCircleWrites();
  });
}

test("retire bridge failures preserve their recovery hint without an agent turn", async () => {
  const ctx = await run("/circles retire proj-a circle-7", {
    "circles.retire": new BridgeRequestError("Authentication failed", "/connect"),
  });
  assert.deepEqual(ctx.card?.lines, [
    { kind: "error", text: "circles: Authentication failed\n  → /connect" },
  ]);
  ctx.assertNoAgentTurn();
  ctx.assertNoOtherCircleWrites();
});
