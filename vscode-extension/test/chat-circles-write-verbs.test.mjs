// Native /circles membership writes use the companion's server-authorized RPCs.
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

const CIRCLE = {
  project_id: "proj-a",
  circle_id: "circle-7",
  name: "Research Circle",
  owner_id: "account-a",
  status: "active",
};
const MEMBERS = [
  { user_id: "account-a", role: "owner", status: "active", added_at: "2026-01-01T00:00:00Z" },
  { user_id: "account-b", role: "member", status: "active", added_at: "2026-01-02T00:00:00Z" },
];

function defaultReply(method, params) {
  if (method === "circles.create") {
    return {
      circle: { ...CIRCLE, circle_id: params.circle_id, name: params.name || params.circle_id },
      created: true,
    };
  }
  if (method === "circles.member_add") return { circle: CIRCLE, members: MEMBERS };
  if (method === "circles.member_remove") return { circle: CIRCLE, members: MEMBERS.slice(0, 1) };
  throw new Error(`unexpected RPC ${method}`);
}

async function run(command, replies = {}, username = "account-a") {
  const calls = [];
  const agentCalls = [];
  const posts = [];
  const bridge = new EventEmitter();
  bridge.initResult = { config: { username } };
  bridge.ensureStarted = async () => {};
  bridge.reconnect = async () => {};
  bridge.request = async (method, params) => {
    calls.push({ method, params });
    if (method === "dispatch_slash_command" || method === "send_message") agentCalls.push({ method, params });
    const reply = Object.hasOwn(replies, method) ? replies[method] : defaultReply(method, params);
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
  };
}

test("/circles enter creates the caller's personal cell with the initialized identity", async () => {
  const ctx = await run("/circles enter proj-a");
  assert.deepEqual(ctx.calls, [
    { method: "circles.create", params: { project_id: "proj-a", circle_id: "account-a" } },
  ]);
  assert.deepEqual(ctx.card?.lines, [
    { kind: "info", text: "Entered proj-a/account-a — your personal cell." },
  ]);
  ctx.assertNoAgentTurn();
});

test("/circles create sends the full name and renders the returned circle", async () => {
  const ctx = await run("/circles create proj-a circle-7 Research Circle");
  assert.deepEqual(ctx.calls, [
    {
      method: "circles.create",
      params: { project_id: "proj-a", circle_id: "circle-7", name: "Research Circle" },
    },
  ]);
  assert.deepEqual(ctx.card?.lines, [
    { kind: "info", text: "Circle proj-a/circle-7 (owner account-a) ready." },
  ]);
  ctx.assertNoAgentTurn();

  const unnamed = await run("/circles create proj-a circle-7");
  assert.deepEqual(unnamed.calls[0]?.params, {
    project_id: "proj-a",
    circle_id: "circle-7",
    name: "",
  });
  unnamed.assertNoAgentTurn();
});

test("/circles add defaults to member and renders the returned roster", async () => {
  const ctx = await run("/circles add proj-a circle-7 account-b");
  assert.deepEqual(ctx.calls, [
    {
      method: "circles.member_add",
      params: { project_id: "proj-a", circle_id: "circle-7", user_id: "account-b", role: "member" },
    },
  ]);
  assert.deepEqual(ctx.card?.lines, [
    {
      kind: "info",
      text: "circle proj-a/circle-7 members (2):\n" +
        "  account-a · owner · active · 2026-01-01T00:00:00Z\n" +
        "  account-b · member · active · 2026-01-02T00:00:00Z",
    },
  ]);
  ctx.assertNoAgentTurn();
});

test("/circles add accepts the console's admin role", async () => {
  const ctx = await run("/circles add proj-a circle-7 account-b --role admin");
  assert.deepEqual(ctx.calls[0], {
    method: "circles.member_add",
    params: { project_id: "proj-a", circle_id: "circle-7", user_id: "account-b", role: "admin" },
  });
  ctx.assertNoAgentTurn();
});

test("/circles remove sends the member id and renders the remaining roster", async () => {
  const ctx = await run("/circles remove proj-a circle-7 account-b");
  assert.deepEqual(ctx.calls, [
    {
      method: "circles.member_remove",
      params: { project_id: "proj-a", circle_id: "circle-7", user_id: "account-b" },
    },
  ]);
  assert.deepEqual(ctx.card?.lines, [
    {
      kind: "info",
      text: "circle proj-a/circle-7 members (1):\n  account-a · owner · active · 2026-01-01T00:00:00Z",
    },
  ]);
  ctx.assertNoAgentTurn();
});

for (const [command, usage] of [
  ["/circles enter", "/circles enter PROJECT"],
  ["/circles enter proj-a extra", "/circles enter PROJECT"],
  ["/circles create proj-a", "/circles create PROJECT CIRCLE"],
  ["/circles add proj-a circle-7", "/circles add PROJECT CIRCLE USER"],
  ["/circles add proj-a circle-7 account-b --role owner", "/circles add PROJECT CIRCLE USER"],
  ["/circles add proj-a circle-7 account-b --role", "/circles add PROJECT CIRCLE USER"],
  ["/circles remove proj-a circle-7", "/circles remove PROJECT CIRCLE USER"],
  ["/circles remove proj-a circle-7 account-b extra", "/circles remove PROJECT CIRCLE USER"],
]) {
  test(`${command} reports usage without an RPC or agent turn`, async () => {
    const ctx = await run(command);
    assert.equal(ctx.card?.lines[0]?.kind, "error");
    assert.match(ctx.card?.lines[0]?.text ?? "", /usage:/);
    assert.ok(ctx.card?.lines[0]?.text.includes(usage));
    assert.deepEqual(ctx.calls, []);
    ctx.assertNoAgentTurn();
  });
}

test("/circles enter refuses to invent a caller id when identity is unavailable", async () => {
  const ctx = await run("/circles enter proj-a", {}, "");
  assert.deepEqual(ctx.card?.lines, [
    { kind: "error", text: "circles: the caller id is unknown (no JWT decoded) — sign in first" },
  ]);
  assert.deepEqual(ctx.calls, []);
  ctx.assertNoAgentTurn();
});

for (const [command, method] of [
  ["/circles enter proj-a", "circles.create"],
  ["/circles create proj-a circle-7", "circles.create"],
  ["/circles add proj-a circle-7 account-b", "circles.member_add"],
  ["/circles remove proj-a circle-7 account-b", "circles.member_remove"],
]) {
  test(`${command} surfaces bridge failure hints without an agent turn`, async () => {
    const ctx = await run(command, { [method]: new BridgeRequestError("Authentication failed", "/connect") });
    assert.deepEqual(ctx.card?.lines, [
      { kind: "error", text: "circles: Authentication failed\n  → /connect" },
    ]);
    ctx.assertNoAgentTurn();
  });
}

test("write replies must contain a circle or valid member rows", async () => {
  const created = await run("/circles create proj-a circle-7", { "circles.create": {} });
  assert.deepEqual(created.card?.lines, [
    { kind: "error", text: "circles: the bridge sent no valid circle" },
  ]);
  created.assertNoAgentTurn();

  const added = await run("/circles add proj-a circle-7 account-b", { "circles.member_add": {} });
  assert.deepEqual(added.card?.lines, [
    { kind: "error", text: "circles: the bridge sent no valid members rows" },
  ]);
  added.assertNoAgentTurn();
});
