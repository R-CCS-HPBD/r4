// Read-only /circles forms use the console's circles.list/circles.members RPCs.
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
const { HOST_VERBS } = await import(pathToFileURL(path.join(rootDir, "src/bridge/console-tools.ts")).href);

const LOCAL = {
  session: { id: "s-1", model: "m", cwd: "/tmp", venue: "local" },
  config: { model: "m", cwd: "/tmp", venue: "local" },
};

class FakeBridge extends EventEmitter {
  constructor(replies) {
    super();
    this.replies = replies;
    this.calls = [];
    this.initResult = LOCAL;
    this.turnInFlight = false;
  }

  async ensureStarted() {}
  async reconnect() {}
  respondApproval() {}
  respondAskUser() {}
  cancelTurn() {}

  async request(method, params = {}, timeoutMs) {
    this.calls.push({ method, params, timeoutMs });
    const reply = this.replies[method];
    if (reply instanceof Error) throw reply;
    if (typeof reply === "function") return reply(params);
    if (reply !== undefined) return reply;
    if (method === "list_slash_commands") return { commands: [] };
    if (method === "list_sessions") return { sessions: [LOCAL.session] };
    if (method === "get_config") return LOCAL.config;
    if (method === "list_models") return { models: [{ id: "m", label: "Model" }] };
    if (method === "get_session_plan") return { steps: [] };
    if (method === "get_changed_files") return { files: [] };
    if (method === "get_session_inbox") return { messages: [] };
    if (method === "get_session_status") return { state: "idle" };
    return {};
  }
}

async function run(command, replies = {}) {
  const posted = [];
  const bridge = new FakeBridge(replies);
  const host = new BridgeAgentHost(bridge, (message) => posted.push(message));
  await host.initialize();
  await host.send(command);
  return {
    bridge,
    card: posted.filter((message) => message.type === "slashOutput").at(-1),
    calls(method) {
      return bridge.calls.filter((call) => call.method === method);
    },
    assertNoAgentTurn() {
      const methods = bridge.calls.map((call) => call.method);
      assert.ok(!methods.includes("send_message"));
      assert.ok(!methods.includes("confirm_plan"));
      assert.ok(!methods.includes("dispatch_slash_command"));
    },
    assertNoCircleWrites() {
      const writes = bridge.calls.filter((call) => call.method.startsWith("circles.") && !["circles.list", "circles.members"].includes(call.method));
      assert.deepEqual(writes, []);
    },
  };
}

function circle(index) {
  return {
    project_id: "proj-a",
    circle_id: `circle-${index}`,
    name: `Circle ${index}`,
    owner_id: "owner-a",
    status: "active",
    role: index % 2 ? "member" : "admin",
    member_count: index,
  };
}

test("bare /circles lists with empty params and bounds the card at 30 rows", async () => {
  const ctx = await run("/circles", { "circles.list": { circles: Array.from({ length: 31 }, (_, index) => circle(index)), count: 31 } });

  const lines = ctx.card.lines[0].text.split("\n");
  assert.equal(ctx.card.lines[0].kind, "info");
  assert.equal(lines[0], "circles (31):");
  assert.equal(lines.length, 32);
  assert.match(lines[1], /^  proj-a\/circle-0 · Circle 0 · admin · 0 members · active$/);
  assert.match(lines[30], /^  proj-a\/circle-29 · Circle 29 · member · 29 members · active$/);
  assert.equal(lines[31], "  … 1 more");
  assert.deepEqual(ctx.calls("circles.list"), [{ method: "circles.list", params: {}, timeoutMs: 15_000 }]);
  ctx.assertNoAgentTurn();
  ctx.assertNoCircleWrites();
});

test("/circles PROJECT passes project_id and renders the available circle fields", async () => {
  const ctx = await run("/circles proj-b", {
    "circles.list": { circles: [{ ...circle(1), project_id: "proj-b", role: undefined, member_count: undefined }], count: 1 },
  });

  assert.deepEqual(ctx.card.lines, [{ kind: "info", text: "circles (1):\n  proj-b/circle-1 · Circle 1 · active" }]);
  assert.deepEqual(ctx.calls("circles.list"), [{ method: "circles.list", params: { project_id: "proj-b" }, timeoutMs: 15_000 }]);
  ctx.assertNoAgentTurn();
  ctx.assertNoCircleWrites();
});

for (const command of ["/circles proj-a circle-7", "/circles members proj-a circle-7"]) {
  test(`${command} reads and renders account, role, status and join metadata`, async () => {
    const ctx = await run(command, {
      "circles.members": {
        project_id: "proj-a",
        circle_id: "circle-7",
        members: [
          { user_id: "account-a", account: "account-a", role: "admin", status: "active", added_at: "2026-01-02T03:04:05Z" },
          { user_id: "account-b", role: "member", status: "invited" },
        ],
      },
    });

    assert.deepEqual(ctx.card.lines, [{
      kind: "info",
      text: "circle proj-a/circle-7 (2):\n  account-a · admin · active · 2026-01-02T03:04:05Z\n  account-b · member · invited",
    }]);
    assert.deepEqual(ctx.calls("circles.members"), [{
      method: "circles.members",
      params: { project_id: "proj-a", circle_id: "circle-7" },
      timeoutMs: 15_000,
    }]);
    ctx.assertNoAgentTurn();
    ctx.assertNoCircleWrites();
  });
}

test("valid empty lists and rosters have explicit empty output", async () => {
  const listed = await run("/circles", { "circles.list": { circles: [], count: 0 } });
  assert.deepEqual(listed.card.lines, [{ kind: "info", text: "circles — none visible to this caller (verified identity)" }]);

  const roster = await run("/circles members proj-a circle-7", {
    "circles.members": { project_id: "proj-a", circle_id: "circle-7", members: [] },
  });
  assert.deepEqual(roster.card.lines, [{ kind: "info", text: "circle proj-a/circle-7: no visible members" }]);
});

for (const command of ["/circles members", "/circles members proj-a", "/circles members proj-a circle-7 extra", "/circles proj-a circle-7 extra"]) {
  test(`${command} is an explicit usage error without an RPC`, async () => {
    const ctx = await run(command);
    assert.deepEqual(ctx.card.lines, [{
      kind: "error",
      text: "circles: usage: /circles [PROJECT] · /circles PROJECT CIRCLE · /circles members PROJECT CIRCLE",
    }]);
    assert.equal(ctx.calls("circles.list").length, 0);
    assert.equal(ctx.calls("circles.members").length, 0);
    ctx.assertNoAgentTurn();
    ctx.assertNoCircleWrites();
  });
}

test("list bridge failures preserve bridgeErrorHint and malformed replies are not empty success", async () => {
  const failed = await run("/circles", { "circles.list": new BridgeRequestError("Authentication failed", "/connect") });
  assert.deepEqual(failed.card.lines, [{ kind: "error", text: "circles: Authentication failed\n  → /connect" }]);
  failed.assertNoAgentTurn();
  failed.assertNoCircleWrites();

  for (const reply of [null, {}, { circles: null }]) {
    const malformed = await run("/circles", { "circles.list": () => reply });
    assert.deepEqual(malformed.card.lines, [{ kind: "error", text: "circles: the bridge sent no valid circles rows" }]);
    malformed.assertNoAgentTurn();
    malformed.assertNoCircleWrites();
  }
});

test("roster bridge failures and malformed replies are explicit errors", async () => {
  const command = "/circles proj-a circle-7";
  const failed = await run(command, { "circles.members": new Error("roster store unavailable") });
  assert.deepEqual(failed.card.lines, [{ kind: "error", text: "circles: roster store unavailable" }]);
  failed.assertNoAgentTurn();
  failed.assertNoCircleWrites();

  for (const reply of [null, {}, { members: null }]) {
    const malformed = await run(command, { "circles.members": () => reply });
    assert.deepEqual(malformed.card.lines, [{ kind: "error", text: "circles: the bridge sent no valid members rows" }]);
    malformed.assertNoAgentTurn();
    malformed.assertNoCircleWrites();
  }
});

test("/circles retire uses the native circle write dispatcher", async () => {
  const ctx = await run("/circles retire proj-a circle-7", {
    "circles.retire": { status: "ok", circle: { ...circle(7), status: "retired" } },
  });
  assert.deepEqual(ctx.card.lines, [{ kind: "info", text: "Circle proj-a/circle-7 retired." }]);
  assert.equal(ctx.calls("circles.list").length, 0);
  assert.equal(ctx.calls("circles.members").length, 0);
  assert.deepEqual(ctx.calls("circles.retire"), [{
    method: "circles.retire",
    params: { project_id: "proj-a", circle_id: "circle-7" },
    timeoutMs: 15_000,
  }]);
  ctx.assertNoAgentTurn();
});

test("/help circles lists native membership writes including retirement", async () => {
  const entry = HOST_VERBS.find((verb) => verb.name === "circles");
  assert.equal(entry?.category, "endpoint");
  assert.match(entry?.help ?? "", /membership writes/);
  assert.match(entry?.help ?? "", /enter\/create\/add\/remove\/retire/);

  const ctx = await run("/help circles");
  assert.deepEqual(ctx.card.lines, [{ kind: "info", text: `/circles — ${entry?.help}` }]);
  ctx.assertNoAgentTurn();
});

test("the parity row names native membership writes including retirement", () => {
  const matrix = JSON.parse(readFileSync(path.join(rootDir, "parity/console-parity.json"), "utf8"));
  const row = matrix.rows.find((candidate) => candidate.id === "slash:/circles");
  assert.equal(row?.status, "partial");
  assert.equal(row?.evidence, "vscode-extension/src/bridge/chat-verbs.ts");
  assert.match(row?.note ?? "", /chat-circles-verb\.test\.mjs/);
  assert.match(row?.note ?? "", /enter, create, add, remove and retire/);
  assert.match(row?.note ?? "", /circles\.retire/);

  const markdown = readFileSync(path.join(rootDir, "PARITY.md"), "utf8");
  const line = markdown.split("\n").find((candidate) => candidate.startsWith("| `slash:/circles` |"));
  assert.ok(line?.includes("| console | partial |"));
  assert.ok(line?.includes("chat-circles-verb.test.mjs"));
});
