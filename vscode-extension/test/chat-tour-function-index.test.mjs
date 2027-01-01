// /tour map and /tour index render the live merged catalog locally.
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
        source: stripTypeScriptTypes(readSource(specifier), { mode: "transform" }),
      };
    }
    return nextLoad(specifier, context);
  },
});

function readSource(specifier) {
  return readFileSync(fileURLToPath(specifier), "utf8");
}

const { BridgeAgentHost } = await import(pathToFileURL(path.join(rootDir, "src/bridge/bridge-agent-host.ts")).href);
const { buildTourLines } = await import(
  pathToFileURL(path.join(rootDir, "../packages/r4-tui-v3/src/lib/tour.ts")).href
);
const { mergeCatalog } = await import(pathToFileURL(path.join(rootDir, "src/bridge/console-tools.ts")).href);

const bridgeRows = [
  {
    name: "zz-tour-index-entry",
    help: "A command outside the guided chapters",
    category: "project",
    subcommands: ["one"],
  },
  { name: "help", help: "The bridge row must not replace the native help verb", category: "help" },
];

function tourOptions(entries) {
  return {
    entries: entries.map((entry) => ({
      ...entry,
      takesArgs: false,
      subs: (entry.subcommands ?? []).map((name) => ({ name, help: "" })),
    })),
    projectSubs: [],
    endpointSubs: [],
  };
}

const familyRows = [
  { name: "project", help: "Project lifecycle", category: "project", subcommands: ["list", "create"] },
  { name: "endpoint", help: "Endpoint lifecycle", category: "endpoint", subcommands: ["list", "up", "restart"] },
];

class FakeBridge extends EventEmitter {
  calls = [];
  starts = 0;

  constructor(rows = bridgeRows) {
    super();
    this.rows = rows;
  }

  async ensureStarted() {
    this.starts += 1;
  }

  async request(method, params, timeoutMs) {
    this.calls.push([method, params, timeoutMs]);
    if (method === "list_slash_commands") return { commands: this.rows };
    throw new Error(`unexpected RPC: ${method}`);
  }
}

function makeHost(rows = bridgeRows) {
  const bridge = new FakeBridge(rows);
  const posts = [];
  const host = new BridgeAgentHost(bridge, (message) => posts.push(message));
  host.ready = true;
  return { bridge, posts, host };
}

function card(posts) {
  const result = posts.filter((message) => message.type === "slashOutput").at(-1);
  assert.ok(result, "expected a native output card");
  return result;
}

function assertLocal(ctx) {
  assert.equal(ctx.bridge.starts, 0, "tour must not start the bridge");
  assert.deepEqual(ctx.bridge.calls, [], "tour must not issue an RPC");
  assert.equal(
    ctx.posts.some((message) => ["turn", "turnOpened", "assistantDelta"].includes(message.type)),
    false,
    "tour must not start a chat turn",
  );
}

test("map and index use the full merged catalog and stay local", async () => {
  const ctx = makeHost();
  await ctx.host.tools.refreshCatalog();
  ctx.bridge.calls = [];
  const expected = buildTourLines(tourOptions(mergeCatalog(bridgeRows))).join("\n");

  for (const alias of ["map", "index"]) {
    await ctx.host.send(`/tour ${alias}`);

    const result = card(ctx.posts);
    assert.equal(result.command, `/tour ${alias}`);
    assert.deepEqual(result.lines, [{ kind: "info", text: expected }]);
    assert.match(result.lines[0].text, /— project lifecycle \(knowledge build\) —/);
    assert.match(result.lines[0].text, /\/zz-tour-index-entry — A command outside the guided chapters/);
    assert.match(result.lines[0].text, /· one/);
    assert.match(result.lines[0].text, /\/help — Commands by category/);
    assertLocal(ctx);
  }
});

test("project and endpoint families keep their shared help rows", async () => {
  const ctx = makeHost(familyRows);
  await ctx.host.tools.refreshCatalog();
  ctx.bridge.calls = [];

  await ctx.host.send("/tour map");

  const text = card(ctx.posts).lines[0].text;
  assert.match(text, /· list — List projects/);
  assert.match(text, /· create — Create and select a project/);
  assert.match(text, /· up — Provision an endpoint/);
  assert.match(text, /· restart/);
  assertLocal(ctx);
});

test("the catalog dependency returns an immutable point-in-time snapshot", async () => {
  const ctx = makeHost();
  await ctx.host.tools.refreshCatalog();
  const snapshot = ctx.host.tools.catalogSnapshot();

  assert.ok(Object.isFrozen(snapshot));
  assert.ok(snapshot.every((entry) => Object.isFrozen(entry)));
  const entry = snapshot.find((row) => row.name === "zz-tour-index-entry");
  assert.ok(Object.isFrozen(entry.subcommands));
  assert.throws(() => snapshot.push({ name: "not-allowed" }), TypeError);
  assert.throws(() => entry.subcommands.push("two"), TypeError);
  assert.equal(ctx.host.tools.catalogSnapshot().some((row) => row.name === "not-allowed"), false);
  assert.deepEqual(ctx.host.tools.catalogSnapshot().find((row) => row.name === "zz-tour-index-entry").subcommands, ["one"]);
});
